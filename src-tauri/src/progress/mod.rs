//! What a session is working on right now, for the progress strip under its terminal: live output
//! of the commands its agent runs, CI runs of its repository, and the steps the agent reports.
//! Nothing here runs in the background: work happens only when a command asks for it.

pub mod ci;
pub mod outputs;
pub mod tasks;
