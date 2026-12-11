import test from "node:test";
import assert from "node:assert/strict";
import {
  buildInviteCode,
  formatShortEndpointId,
  isValidEndpointId,
  isValidRelayUrl,
  parsePeerInviteInput,
} from "../src/lib/teamInvite.ts";

const SAMPLE_ID =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("parsePeerInviteInput unwraps velox:// invite URI and decodes display name", () => {
  const uri = buildInviteCode(SAMPLE_ID, "Benjamín Dev");
  assert.equal(uri, `velox://${SAMPLE_ID}?name=Benjam%C3%ADn%20Dev`);

  const parsed = parsePeerInviteInput(`  ${uri}  `);
  assert.equal(parsed.fromInviteUri, true);
  assert.equal(parsed.endpointId, SAMPLE_ID);
  assert.equal(parsed.suggestedName, "Benjamín Dev");
  assert.equal(isValidEndpointId(parsed.endpointId), true);
});

test("parsePeerInviteInput handles uppercase scheme, trailing slash, raw IDs and invalid inputs", () => {
  const messy = parsePeerInviteInput(`VELOX://${SAMPLE_ID}/?foo=1&name=Rodolfo+M#frag`);
  assert.equal(messy.fromInviteUri, true);
  assert.equal(messy.endpointId, SAMPLE_ID);
  assert.equal(messy.suggestedName, "Rodolfo M");

  const raw = parsePeerInviteInput(SAMPLE_ID);
  assert.equal(raw.fromInviteUri, false);
  assert.equal(raw.endpointId, SAMPLE_ID);
  assert.equal(raw.suggestedName, null);

  assert.equal(isValidEndpointId("not-a-key"), false);
  assert.equal(isValidEndpointId("100.64.0.10:43120"), false);
  assert.equal(formatShortEndpointId(SAMPLE_ID), "01234567…cdef");
});

test("isValidRelayUrl accepts empty, https, and http URLs and rejects invalid values", () => {
  assert.equal(isValidRelayUrl(""), true);
  assert.equal(isValidRelayUrl("   "), true);
  assert.equal(isValidRelayUrl("https://relay.example.com"), true);
  assert.equal(isValidRelayUrl("http://127.0.0.1:3340"), true);
  assert.equal(isValidRelayUrl("ftp://relay.example.com"), false);
  assert.equal(isValidRelayUrl("not-a-url"), false);
});
