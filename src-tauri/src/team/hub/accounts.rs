//! Which account a new worker runs on. An agent kind can have several accounts on this machine
//! (Claude config dirs, Antigravity profiles); Velox gives more workers to the accounts with more
//! usage left, so one account is not used up while another stays idle.

use super::*;
use crate::team::api::{AccountChoice, AccountReason};
use crate::domain::agent::{
    agy_isolated_profile_dir, home_dir, is_isolated_agy_preset, AGY_FILE_TOKEN,
};
use crate::usage::{
    is_claude_signed_in, UsageAccount, UsageService, UsageWindow, WindowScope,
};
use chrono::DateTime;

/// A window this full counts as used up: the worker would hit the limit almost at once.
pub(super) const EXHAUSTED_PERCENT: f64 = 95.0;
/// A session only moves to an account with less than this used, so it does not move again soon.
const RELAY_TARGET_PERCENT: f64 = 70.0;
/// Agents whose usage Velox can read, so a session can move to them.
const RELAY_KINDS: [AgentKind; 3] = [AgentKind::Claude, AgentKind::Agy, AgentKind::Codex];
/// What a live worker counts for, in points of usage: its spending shows up in the numbers late,
/// so without this a burst of spawns would all land on one account.
const WORKER_PERCENT: f64 = 15.0;
/// Assumed for an account whose usage is unknown, so it neither wins over one known to be nearly
/// free nor loses to one nearly full.
const UNKNOWN_PERCENT: f64 = 50.0;
/// Longest a spawn waits for usage numbers when there are none yet.
const USAGE_WAIT: Duration = Duration::from_secs(2);
const DEFAULT_ACCOUNT: &str = "default";

#[derive(Debug, Clone, Copy)]
struct Gauge {
    used: f64,
    resets_at: Option<DateTime<Utc>>,
}

/// One account a worker could run on. `None` gauges are unknown.
#[derive(Debug, Clone)]
struct Candidate {
    preset_id: String,
    account: String,
    /// Workers running on this account now, plus spawns already reserved for it.
    live: usize,
    short: Option<Gauge>,
    weekly: Option<Gauge>,
    /// Last numbers of an account that could not be read lately. Usage never goes down before a
    /// reset, so the real one is at least this.
    at_least: f64,
}

impl Candidate {
    fn exhausted_gauges(&self) -> impl Iterator<Item = &Gauge> {
        [&self.short, &self.weekly]
            .into_iter()
            .flatten()
            .filter(|g| g.used >= EXHAUSTED_PERCENT)
    }

    fn is_exhausted(&self) -> bool {
        self.exhausted_gauges().next().is_some()
    }

    /// The fullest window: the one that would stop a worker first.
    fn used(&self) -> f64 {
        [&self.short, &self.weekly]
            .into_iter()
            .flatten()
            .map(|g| g.used)
            .reduce(f64::max)
            .unwrap_or(UNKNOWN_PERCENT)
            .max(self.at_least)
    }

    /// Usage once its live workers are counted in.
    fn expected_use(&self) -> f64 {
        self.used() + self.live as f64 * WORKER_PERCENT
    }

    /// When every used-up window is free again. `None` when one of them is unknown.
    fn usable_at(&self) -> Option<DateTime<Utc>> {
        self.exhausted_gauges()
            .map(|g| g.resets_at)
            .collect::<Option<Vec<_>>>()?
            .into_iter()
            .max()
    }
}

/// Keeps the candidates with the lowest `value`; `true` if that ruled any out. An unknown value
/// cannot be compared, so then nobody is ruled out.
fn keep_lowest<T: PartialOrd + Copy>(
    pool: &mut Vec<&Candidate>,
    value: impl Fn(&Candidate) -> Option<T>,
) -> bool {
    let Some(values) = pool.iter().map(|c| value(c)).collect::<Option<Vec<T>>>() else {
        return false;
    };
    let Some(lowest) = values.iter().copied().reduce(|a, b| if b < a { b } else { a }) else {
        return false;
    };
    let before = pool.len();
    let mut values = values.into_iter();
    pool.retain(|_| values.next().is_some_and(|v| v <= lowest));
    pool.len() < before
}

/// Picks the account for one more worker, and the rule that decided. `None` only without
/// candidates.
fn choose_account(candidates: &[Candidate]) -> Option<(&Candidate, AccountReason)> {
    let mut pool: Vec<&Candidate> = candidates.iter().filter(|c| !c.is_exhausted()).collect();
    if pool.is_empty() {
        let first = candidates.iter().min_by_key(|c| {
            let at = c.usable_at();
            // An unknown reset goes last.
            (at.is_none(), at, c.live, c.preset_id.as_str())
        })?;
        return Some((first, AccountReason::AllExhausted));
    }
    let mut reason = match (candidates.len(), pool.len()) {
        (1, _) => AccountReason::OnlyAccount,
        (_, 1) => AccountReason::OthersExhausted,
        _ => AccountReason::Tie,
    };
    let least = pool.iter().map(|c| c.used()).fold(f64::INFINITY, f64::min);
    let most = pool.iter().map(|c| c.used()).fold(0.0, f64::max);
    if keep_lowest(&mut pool, |c| Some(c.expected_use())) {
        // A fuller account, or an equal one, can only win because the others are busier.
        reason = if least < most && pool.iter().any(|c| c.used() <= least) {
            AccountReason::MostLeft
        } else {
            AccountReason::FewestWorkers
        };
    }
    if keep_lowest(&mut pool, |c| Some(c.live)) {
        reason = AccountReason::FewestWorkers;
    }
    if keep_lowest(&mut pool, |c| c.weekly.map(|g| g.used)) {
        reason = AccountReason::LowerWeekly;
    }
    if keep_lowest(&mut pool, |c| c.short.map(|g| g.used)) {
        reason = AccountReason::LowerShort;
    }
    if keep_lowest(&mut pool, |c| c.weekly.and_then(|g| g.resets_at)) {
        reason = AccountReason::ResetsSooner;
    }
    let winner = pool.into_iter().min_by(|a, b| a.preset_id.cmp(&b.preset_id))?;
    Some((winner, reason))
}

/// The fullest window of `scope` that applies to `model`. Some windows only cover a group of
/// models ("7d Opus", "5h Gemini"): those count when the model is in the group. If an account
/// has nothing but groups (Antigravity) and none matches, its default group, Gemini, is used.
fn gauge(windows: &[UsageWindow], scope: WindowScope, model: Option<&str>) -> Option<Gauge> {
    let model = model.map(str::to_ascii_lowercase);
    let grouped: Vec<(Option<String>, &UsageWindow)> = windows
        .iter()
        .filter(|w| w.scope == scope)
        .map(|w| (w.label.split_once(' ').map(|(_, g)| g.to_ascii_lowercase()), w))
        .collect();
    let mut matching: Vec<&UsageWindow> = grouped
        .iter()
        .filter(|(group, _)| match (group, &model) {
            (None, _) => true,
            (Some(g), Some(m)) => g.split('/').any(|part| m.contains(part)),
            (Some(_), None) => false,
        })
        .map(|(_, w)| *w)
        .collect();
    if matching.is_empty() {
        matching.extend(
            grouped
                .iter()
                .find(|(g, _)| g.as_deref() == Some("gemini"))
                .or(grouped.first())
                .map(|(_, w)| *w),
        );
    }
    matching
        .into_iter()
        .max_by(|a, b| a.used_percent.total_cmp(&b.used_percent))
        .map(|w| Gauge {
            used: w.used_percent,
            resets_at: w
                .resets_at
                .as_deref()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|d| d.with_timezone(&Utc)),
        })
}

/// [`gauge`] of an account. Old numbers only count while they show a full window that has not
/// reset yet: usage never goes down before that.
fn account_gauge(
    account: Option<&UsageAccount>,
    scope: WindowScope,
    model: Option<&str>,
) -> Option<Gauge> {
    let account = account?;
    gauge(&account.windows, scope, model).filter(|g| {
        !account.outdated || (g.used >= EXHAUSTED_PERCENT && g.resets_at.is_some())
    })
}

/// The least an account with old numbers must have used by now: its fullest window that has not
/// reset. 0 when nothing is known, or when the numbers are recent and [`account_gauge`] has them.
fn outdated_use(account: Option<&UsageAccount>, model: Option<&str>) -> f64 {
    let Some(account) = account.filter(|a| a.outdated) else {
        return 0.0;
    };
    [WindowScope::Short, WindowScope::Long]
        .into_iter()
        .filter_map(|scope| gauge(&account.windows, scope, model))
        .filter(|g| g.resets_at.is_some())
        .map(|g| g.used)
        .fold(0.0, f64::max)
}

/// Whether the login of this account is missing, so a worker would stop at the sign-in screen.
/// `false` when it cannot be told.
fn is_signed_out(preset: &AgentPreset) -> bool {
    match preset.kind {
        AgentKind::Claude => preset
            .env
            .get("CLAUDE_CONFIG_DIR")
            .is_some_and(|dir| !is_claude_signed_in(Path::new(dir))),
        AgentKind::Agy if is_isolated_agy_preset(preset) => preset
            .profile
            .as_deref()
            .and_then(|name| agy_isolated_profile_dir(&home_dir(), name))
            .is_some_and(|dir| !dir.join(AGY_FILE_TOKEN).is_file()),
        _ => false,
    }
}

/// Installed presets of `kind`, without the signed-out accounts while another one is signed in.
fn usable_presets(presets: &[AgentPreset], kind: AgentKind) -> Vec<&AgentPreset> {
    let all: Vec<&AgentPreset> =
        presets.iter().filter(|p| p.installed && p.kind == kind).collect();
    let signed_in: Vec<&AgentPreset> =
        all.iter().copied().filter(|p| !is_signed_out(p)).collect();
    if signed_in.is_empty() { all } else { signed_in }
}

fn kind_name(kind: AgentKind) -> &'static str {
    match kind {
        AgentKind::Claude => "claude",
        AgentKind::Agy => "agy",
        AgentKind::Codex => "codex",
        AgentKind::OpenCode => "opencode",
        AgentKind::Shell => "shell",
    }
}

pub(super) fn kind_from_word(word: &str) -> Option<AgentKind> {
    match word.to_ascii_lowercase().as_str() {
        "claude" | "claude-code" => Some(AgentKind::Claude),
        "agy" | "antigravity" => Some(AgentKind::Agy),
        "codex" => Some(AgentKind::Codex),
        "opencode" => Some(AgentKind::OpenCode),
        "shell" | "pwsh" | "powershell" => Some(AgentKind::Shell),
        _ => None,
    }
}

fn account_name(preset: &AgentPreset) -> &str {
    preset.profile.as_deref().unwrap_or(DEFAULT_ACCOUNT)
}

/// Id of the usage meter of a preset, e.g. "claude:default" or "agy:trabajo".
fn usage_id(preset: &AgentPreset) -> String {
    format!("{}:{}", kind_name(preset.kind), account_name(preset))
}

fn usage_of<'a>(preset: &AgentPreset, usage: &'a [UsageAccount]) -> Option<&'a UsageAccount> {
    let id = usage_id(preset);
    usage.iter().find(|a| a.id == id || a.aliases.contains(&id))
}

/// Same key = same real account, as far as the usage data can tell.
fn account_key(preset: &AgentPreset, usage: &[UsageAccount]) -> String {
    match usage_of(preset, usage) {
        Some(a) => match a.account.as_deref().filter(|name| name.contains('@')) {
            Some(email) => format!("{}:{}", a.provider, email.to_ascii_lowercase()),
            None => a.id.clone(),
        },
        None => usage_id(preset),
    }
}

/// `preset_id` in a form that never means "any account": the preset of an account without a
/// profile has the same id as its kind.
pub(crate) fn exact_preset_id(preset_id: &str) -> String {
    match kind_from_word(preset_id) {
        Some(kind) => format!("{}-{DEFAULT_ACCOUNT}", kind_name(kind)),
        None => preset_id.to_string(),
    }
}

/// What a spawn asked for, before an account is picked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum SpawnTarget {
    Preset {
        id: String,
        label: String,
        /// The caller named this account, rather than Velox falling back to it.
        named: bool,
    },
    AnyAccount(AgentKind),
    /// No agent named: any kind this machine uses. Holds the caller's own kind.
    AnyAgent(AgentKind),
}

/// The agent a session runs, also when it was opened by hand in a shell tab.
pub(super) fn session_kind(session: &SessionRecord) -> AgentKind {
    session
        .active_agent
        .filter(|k| *k != AgentKind::Shell)
        .unwrap_or(session.agent_kind)
}

/// Kinds that share the workers of a caller that names none: its own, plus every installed one
/// whose usage can be read. Being installed is not enough: without a login the worker would stop
/// at the sign-in screen.
fn shared_kinds(own: AgentKind, presets: &[AgentPreset], usage: &[UsageAccount]) -> Vec<AgentKind> {
    let mut kinds = Vec::new();
    for p in presets.iter().filter(|p| p.installed && p.kind != AgentKind::Shell) {
        let has_usage = || usage_of(p, usage).is_some_and(|a| !a.windows.is_empty());
        if !kinds.contains(&p.kind) && (p.kind == own || has_usage()) {
            kinds.push(p.kind);
        }
    }
    kinds
}

/// [`shared_kinds`] by name, for the advice given to leaders.
pub(super) fn shared_kind_names(
    own: AgentKind,
    presets: &[AgentPreset],
    usage: &[UsageAccount],
) -> Vec<&'static str> {
    shared_kinds(own, presets, usage).into_iter().map(kind_name).collect()
}

pub(super) fn resolve_spawn_target(
    requested: Option<&str>,
    caller: &SessionRecord,
    presets: &[AgentPreset],
    balance: bool,
) -> VeloxResult<SpawnTarget> {
    let requested = requested.map(str::trim).filter(|s| !s.is_empty());
    if let Some(raw) = requested {
        let is_listed = presets.iter().any(|p| p.id.eq_ignore_ascii_case(raw));
        let default_account = presets
            .iter()
            .find(|p| p.profile.is_none() && exact_preset_id(&p.id).eq_ignore_ascii_case(raw));
        if let (false, Some(p)) = (is_listed, default_account) {
            return Ok(SpawnTarget::Preset {
                id: p.id.clone(),
                label: p.label.clone(),
                named: true,
            });
        }
    }
    if balance {
        let kind = match requested {
            Some(raw) => kind_from_word(raw),
            None => Some(session_kind(caller)),
        };
        if let Some(kind) = kind.filter(|k| presets.iter().any(|p| p.installed && p.kind == *k)) {
            return Ok(if requested.is_none() && kind != AgentKind::Shell {
                SpawnTarget::AnyAgent(kind)
            } else {
                SpawnTarget::AnyAccount(kind)
            });
        }
    }
    let (id, label) = resolve_spawn_preset(requested, &caller.preset_id, presets)?;
    let named = requested.is_some_and(|raw| raw.eq_ignore_ascii_case(&id));
    Ok(SpawnTarget::Preset { id, label, named })
}

/// The preset a worker will run on. `choice` is `None` when there was no account to tell apart.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SpawnAccount {
    pub preset_id: String,
    pub preset_label: String,
    pub choice: Option<AccountChoice>,
}

/// Holds a place on an account until the worker is running or the spawn is given up.
pub(super) struct AccountReservation<'a> {
    tracker: &'a Mutex<SpawnTracker>,
    request_id: String,
    kept: bool,
}

impl AccountReservation<'_> {
    /// Leaves the place taken: the request now waits for the user's approval.
    pub(super) fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for AccountReservation<'_> {
    fn drop(&mut self) {
        if !self.kept {
            let mut tracker = self.tracker.lock().unwrap_or_else(|e| e.into_inner());
            tracker.reserved.remove(&self.request_id);
        }
    }
}

/// The fullest window of an account, as measured lately.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct AccountUse {
    pub used: f64,
    pub window: &'static str,
    pub resets_at: Option<DateTime<Utc>>,
}

/// Name for people, e.g. "claude trabajo".
pub(super) fn display_name(preset: &AgentPreset) -> String {
    match &preset.profile {
        Some(profile) => format!("{} {profile}", kind_name(preset.kind)),
        None => kind_name(preset.kind).to_string(),
    }
}

/// How full the account of `preset` is. `None` when that is not known well enough to act on.
pub(super) fn account_use(
    preset: &AgentPreset,
    model: Option<&str>,
    usage: &[UsageAccount],
) -> Option<AccountUse> {
    let account = usage_of(preset, usage);
    [(WindowScope::Short, "5h"), (WindowScope::Long, "weekly")]
        .into_iter()
        .filter_map(|(scope, window)| {
            let g = account_gauge(account, scope, model)?;
            Some(AccountUse { used: g.used, window, resets_at: g.resets_at })
        })
        .max_by(|a, b| a.used.total_cmp(&b.used))
}

/// Accounts a session on `own` may move to: signed in, not excluded, and not the same account under
/// another name.
fn relay_presets(
    own: &AgentPreset,
    excluded: &[String],
    presets: &[AgentPreset],
    usage: &[UsageAccount],
) -> Vec<AgentPreset> {
    let mut closed: HashSet<String> = presets
        .iter()
        .filter(|p| excluded.contains(&p.id))
        .map(|p| account_key(p, usage))
        .collect();
    closed.insert(account_key(own, usage));
    presets
        .iter()
        .filter(|p| {
            p.installed
                && RELAY_KINDS.contains(&p.kind)
                && !closed.contains(&account_key(p, usage))
                && !is_signed_out(p)
        })
        .cloned()
        .collect()
}

/// When the first account, `own` included, will have room for a session again.
pub(super) fn next_room_at(
    own: &AgentPreset,
    excluded: &[String],
    presets: &[AgentPreset],
    usage: &[UsageAccount],
) -> Option<DateTime<Utc>> {
    let mut accounts = relay_presets(own, excluded, presets, usage);
    accounts.push(own.clone());
    accounts
        .iter()
        .filter_map(|p| {
            let account = usage_of(p, usage);
            let resets: Vec<Option<DateTime<Utc>>> = [WindowScope::Short, WindowScope::Long]
                .into_iter()
                .filter_map(|scope| account_gauge(account, scope, None))
                .filter(|g| g.used >= RELAY_TARGET_PERCENT)
                .map(|g| g.resets_at)
                .collect();
            resets.into_iter().collect::<Option<Vec<_>>>()?.into_iter().max()
        })
        .min()
}

/// Installed agents grouped by kind, e.g. `claude (2 accounts: personal 12% weekly, trabajo 96% 5h)`.
/// Each account shows its fullest window, when known.
pub(super) fn agents_summary(presets: &[AgentPreset], usage: &[UsageAccount]) -> String {
    let mut kinds: Vec<AgentKind> = Vec::new();
    for p in presets.iter().filter(|p| p.installed && p.kind != AgentKind::Shell) {
        if !kinds.contains(&p.kind) {
            kinds.push(p.kind);
        }
    }
    if kinds.is_empty() {
        return "claude, agy, codex, opencode".to_string();
    }
    let describe = |kind: &AgentKind| {
        let mut seen = HashSet::new();
        let accounts: Vec<String> = usable_presets(presets, *kind)
            .into_iter()
            .filter(|p| seen.insert(account_key(p, usage)))
            .map(|p| {
                let account = usage_of(p, usage);
                let known = [(WindowScope::Long, "weekly"), (WindowScope::Short, "5h")]
                    .into_iter()
                    .filter_map(|(scope, name)| Some((account_gauge(account, scope, None)?.used, name)));
                match known.reduce(|a, b| if b.0 > a.0 { b } else { a }) {
                    Some((used, window)) => format!("{} {used:.0}% {window}", account_name(p)),
                    None => account_name(p).to_string(),
                }
            })
            .collect();
        match accounts.as_slice() {
            [only] if only == DEFAULT_ACCOUNT => kind_name(*kind).to_string(),
            [only] => format!("{} (1 account: {only})", kind_name(*kind)),
            many => format!("{} ({} accounts: {})", kind_name(*kind), many.len(), many.join(", ")),
        }
    };
    kinds.iter().map(describe).collect::<Vec<_>>().join(", ")
}

impl TeamHub {
    /// Lets spawns see how much of each account is used. Without it only live workers count.
    pub fn set_usage_service(&self, usage: Arc<UsageService>) {
        let _ = self.usage.set(usage);
    }

    /// Last known usage, without waiting.
    pub(super) fn recent_usage(&self) -> Vec<UsageAccount> {
        self.usage.get().map(|u| u.recent()).unwrap_or_default()
    }

    /// Usage for a spawn. Numbers that are a bit old are used as they are while new ones are
    /// fetched in the background; only when there are none does it wait, and only briefly.
    pub(super) async fn usage_for_spawn(&self) -> Vec<UsageAccount> {
        if let (Some(service), Some(cfg)) = (self.usage.get(), self.sessions.usage_config()) {
            if cfg.enabled && !service.is_fresh(&cfg) {
                let service = Arc::clone(service);
                let refresh = tokio::spawn(async move {
                    service.snapshot(&cfg, false).await;
                });
                if self.recent_usage().is_empty() {
                    // Giving up on the handle leaves the refresh running.
                    let _ = tokio::time::timeout(USAGE_WAIT, refresh).await;
                }
            }
        }
        self.recent_usage()
    }

    /// Picks the account and takes a place on it under one lock, so spawns arriving together
    /// see each other.
    pub(super) fn reserve_account(
        &self,
        request_id: &str,
        target: &SpawnTarget,
        presets: &[AgentPreset],
        model: Option<&str>,
        usage: &[UsageAccount],
    ) -> VeloxResult<(SpawnAccount, AccountReservation<'_>)> {
        let mut tracker = self.spawn_tracker.lock().unwrap_or_else(|e| e.into_inner());
        let picked = match target {
            SpawnTarget::Preset { id, label, named } => SpawnAccount {
                preset_id: id.clone(),
                preset_label: label.clone(),
                choice: presets
                    .iter()
                    .find(|p| *named && p.id == *id && p.profile.is_some())
                    .map(|p| AccountChoice {
                        name: account_name(p).to_string(),
                        reason: AccountReason::Requested,
                        resets_at: None,
                    }),
            },
            SpawnTarget::AnyAccount(kind) => {
                let load = self.account_load(&tracker, presets, usage);
                Self::pick_account(*kind, &load, presets, model, usage).ok_or_else(|| {
                    VeloxError::InvalidInput(format!("No {} account available", kind_name(*kind)))
                })?
            }
            SpawnTarget::AnyAgent(own) => {
                // Model names belong to one agent, so a model alone means the caller's kind.
                let kinds = match model {
                    Some(_) => vec![*own],
                    None => shared_kinds(*own, presets, usage),
                };
                let load = self.account_load(&tracker, presets, usage);
                Self::pick_agent(&kinds, &load, presets, model, usage).ok_or_else(|| {
                    VeloxError::InvalidInput("No agent account available".to_string())
                })?
            }
        };
        tracker
            .reserved
            .insert(request_id.to_string(), picked.preset_id.clone());
        drop(tracker);
        let reservation = AccountReservation {
            tracker: &self.spawn_tracker,
            request_id: request_id.to_string(),
            kept: false,
        };
        Ok((picked, reservation))
    }

    /// Live workers plus reserved places, per account key.
    fn account_load(
        &self,
        tracker: &SpawnTracker,
        presets: &[AgentPreset],
        usage: &[UsageAccount],
    ) -> HashMap<String, usize> {
        // Read while the tracker is locked: a worker that just left `reserved` is already listed.
        let sessions = self.sessions.list_sessions();
        let live = Self::spawned_pairs(tracker, &sessions)
            .into_iter()
            .filter(|(w, _)| is_live_status(w.status))
            .map(|(w, _)| w.preset_id);
        let mut load = HashMap::new();
        for preset_id in live.chain(tracker.reserved.values().cloned()) {
            if let Some(p) = presets.iter().find(|p| p.id == preset_id) {
                *load.entry(account_key(p, usage)).or_default() += 1;
            }
        }
        load
    }

    /// One candidate per real account of `kind`.
    fn account_candidates(
        kind: AgentKind,
        load: &HashMap<String, usize>,
        presets: &[AgentPreset],
        model: Option<&str>,
        usage: &[UsageAccount],
    ) -> Vec<Candidate> {
        let mut seen = HashSet::new();
        usable_presets(presets, kind)
            .into_iter()
            .filter(|p| seen.insert(account_key(p, usage)))
            .map(|p| {
                let used = usage_of(p, usage);
                Candidate {
                    preset_id: p.id.clone(),
                    account: account_name(p).to_string(),
                    live: load.get(&account_key(p, usage)).copied().unwrap_or(0),
                    short: account_gauge(used, WindowScope::Short, model),
                    weekly: account_gauge(used, WindowScope::Long, model),
                    at_least: outdated_use(used, model),
                }
            })
            .collect()
    }

    fn pick_account(
        kind: AgentKind,
        load: &HashMap<String, usize>,
        presets: &[AgentPreset],
        model: Option<&str>,
        usage: &[UsageAccount],
    ) -> Option<SpawnAccount> {
        Self::spawn_account(&Self::account_candidates(kind, load, presets, model, usage), presets)
    }

    /// Every account of every kind competes on its own: the workers go where usage is left,
    /// whichever agent that is.
    fn pick_agent(
        kinds: &[AgentKind],
        load: &HashMap<String, usize>,
        presets: &[AgentPreset],
        model: Option<&str>,
        usage: &[UsageAccount],
    ) -> Option<SpawnAccount> {
        let accounts: Vec<Candidate> = kinds
            .iter()
            .flat_map(|kind| Self::account_candidates(*kind, load, presets, model, usage))
            .collect();
        Self::spawn_account(&accounts, presets)
    }

    fn spawn_account(candidates: &[Candidate], presets: &[AgentPreset]) -> Option<SpawnAccount> {
        let (best, reason) = choose_account(candidates)?;
        let nothing_to_tell =
            reason == AccountReason::OnlyAccount && best.account == DEFAULT_ACCOUNT;
        Some(SpawnAccount {
            preset_id: best.preset_id.clone(),
            preset_label: presets.iter().find(|p| p.id == best.preset_id)?.label.clone(),
            choice: (!nothing_to_tell).then(|| AccountChoice {
                name: best.account.clone(),
                reason,
                resets_at: (reason == AccountReason::AllExhausted)
                    .then(|| best.usable_at())
                    .flatten()
                    .map(|d| d.to_rfc3339()),
            }),
        })
    }

    /// The account a session on `own` should move to: one of the same agent if any has room, else one
    /// of another agent. With `reserve`, takes a place on it under the same lock, so sessions moving
    /// together see each other; [`TeamHub::release_accounts`] frees it.
    pub(super) fn relay_target(
        &self,
        own: &AgentPreset,
        excluded: &[String],
        model: Option<&str>,
        reserve: Option<&str>,
    ) -> Option<AgentPreset> {
        let presets = self.sessions.list_presets();
        let usage = self.recent_usage();
        let open = relay_presets(own, excluded, &presets, &usage);
        let mut tracker = self.spawn_tracker.lock().unwrap_or_else(|e| e.into_inner());
        let load = self.account_load(&tracker, &presets, &usage);
        let with_room = |kind: AgentKind| {
            // Model names belong to one agent.
            let model = model.filter(|_| kind == own.kind);
            Self::account_candidates(kind, &load, &open, model, &usage)
                .into_iter()
                // Numbers that are missing or old do not prove there is room.
                .filter(|c| c.short.is_some() || c.weekly.is_some())
                .filter(|c| c.used() < RELAY_TARGET_PERCENT)
                .collect::<Vec<_>>()
        };
        let mut accounts = with_room(own.kind);
        if accounts.is_empty() {
            accounts = RELAY_KINDS
                .into_iter()
                .filter(|k| *k != own.kind)
                .flat_map(with_room)
                .collect();
        }
        let (best, _) = choose_account(&accounts)?;
        let target = open.iter().find(|p| p.id == best.preset_id)?.clone();
        if let Some(request_id) = reserve {
            tracker.reserved.insert(request_id.to_string(), target.id.clone());
        }
        Some(target)
    }

    /// Frees the places of requests that will not become workers.
    pub(super) fn release_accounts<'a>(&self, request_ids: impl IntoIterator<Item = &'a String>) {
        let mut tracker = self.spawn_tracker.lock().unwrap_or_else(|e| e.into_inner());
        for id in request_ids {
            tracker.reserved.remove(id);
        }
    }
}

#[cfg(test)]
#[path = "accounts_tests.rs"]
mod tests;
