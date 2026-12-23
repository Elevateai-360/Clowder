// Run: bash .superpowers/all.sh redact
import assert from "node:assert/strict";
import { redact } from "./redact";

const M = "[redacted]";
const cases: [string, string][] = [
  // query parameters
  ["GET https://api.x.com/v1?api_key=abc123def&q=cats", `GET https://api.x.com/v1?api_key=${M}&q=cats`],
  ["https://x.com/cb?code=1&access_token=zzz.yyy&state=s", `https://x.com/cb?code=${M}&access_token=${M}&state=s`],
  ["https://s3.aws/o?X-Amz-Signature=deadbeef01&X-Amz-Date=2026", `https://s3.aws/o?X-Amz-Signature=${M}&X-Amz-Date=2026`],
  ["/login?session=abcd&next=/", `/login?session=${M}&next=/`],
  // key=value
  ["password=hunter2 user=sam", `password=${M} user=sam`],
  ["CLIENT_SECRET=s3cr3t", `CLIENT_SECRET=${M}`],
  ["auth=xyz; path=/", `auth=${M}; path=/`],
  // "key": "value"
  ['{"apiKey": "abc123", "name": "x"}', `{"apiKey": "${M}", "name": "x"}`],
  ["{ 'refresh_token': 'r-1' }", `{ 'refresh_token': '${M}' }`],
  ['{"password":"p\\"q","ok":1}', `{"password":"${M}","ok":1}`],
  // Bearer / Basic
  ["Authorization: Bearer abc.def-ghi_123", `Authorization: ${M}`],
  ["authorization: Basic dXNlcjpwYXNz", `authorization: ${M}`],
  ["sent with authorization=Bearer abcdef", `sent with authorization=Bearer ${M}`],
  ["curl -H 'Bearer abcdefghijklmnop1234'", `curl -H 'Bearer ${M}'`],
  ["header Basic dXNlcjpwYXNzd29yZDEyMw==", `header Basic ${M}`],
  // quoted values
  ['password="hunter2" user=sam', `password="${M}" user=sam`],
  ["api_key='abc' next", `api_key='${M}' next`],
  // header lines, also in a multi-line block
  ["x-api-key: abc123", `x-api-key: ${M}`],
  ["token: abc123", `token: ${M}`],
  ["GET /v1\nX-Api-Key: abc123\nAccept: json\n  session: s-9", `GET /v1\nX-Api-Key: ${M}\nAccept: json\n  session: ${M}`],
  // escaped JSON inside a string
  ['body: "{\\"access_token\\":\\"abc.def\\",\\"ok\\":1}"', `body: "{\\"access_token\\":\\"${M}\\",\\"ok\\":1}"`],
  // more key shapes
  ["paddle pdl_live_apikey_01abcdefgh", `paddle ${M}`],
  ["paddle pdl_sdbx_apikey_01abcdefgh", `paddle ${M}`],
  ["supabase sb_secret_abcdefgh123 and sbp_0123456789abcdef0123", `supabase ${M} and ${M}`],
  ["stripe sk_live_abcdefgh123 rk_live_abcdefgh123", `stripe ${M} ${M}`],
  ["google AIzaSyA1234567890abcdefghijklmnopqrstuv", `google ${M}`],
  ["gh gho_abcdefghijklmnop1234 ghu_abcdefghijklmnop1234 ghs_abcdefghijklmnop1234 ghr_abcdefghijklmnop1234", `gh ${M} ${M} ${M} ${M}`],
  ["https://user:secretpw@example.com/x", `https://user:${M}@example.com/x`],
  ["http://127.0.0.1:53682/auth/callback?code=abc123&state=s", `http://127.0.0.1:53682/auth/callback?code=${M}&state=s`],
  // key shapes
  ["using sk-ant-api03-AbCdEf123456 now", `using ${M} now`],
  ["key sk-proj-1234567890abcdef", `key ${M}`],
  ["slack xoxb-1234-5678-abcdef", `slack ${M}`],
  ["slack xoxp-1234-5678-abcdef and xapp-1-A0B-123-abc", `slack ${M} and ${M}`],
  ["gh ghp_abcdefghijklmnopqrstuvwxyz0123456789", `gh ${M}`],
  ["gh github_pat_11ABCDEFG0123456789_abcdefghijklmnop", `gh ${M}`],
  ["aws AKIAIOSFODNN7EXAMPLE end", `aws ${M} end`],
  ["jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", `jwt ${M}`],
  ["vault:key-123 sent", `${M} sent`],
  ["postgres://u:pw@db:5432/x", `postgres://u:${M}@db:5432/x`],
];
for (const [input, want] of cases) assert.equal(redact(input), want, input);

// normal text passes through unchanged
for (const plain of [
  "createWindow: begin",
  "loadURL http://localhost:5173 done on attempt 2",
  "updates: portable Clowder-0.35.0.exe downloaded (1234 bytes, sha256 verified)",
  "Run finished · 1200 in / 300 out tokens",
  "Pressed the keyboard shortcut ctrl+s in Notepad",
  "skeleton task-list and a.b.c file names",
  "render-process-gone {\"reason\":\"crashed\",\"exitCode\":1}",
  "",
  // review: not over-masked
  "author=Sam keyboard=us monkey=banana",
  "input_tokens=1234 output_tokens=56 maxTokens 4096",
  '{"input_tokens": 1200, "max_tokens": "4096"}',
  "Bearer tokens are short-lived",
  "Basic auth is off",
  "token_type=bearer",
  "https://example.com:8443/path",
]) assert.equal(redact(plain), plain, plain);

// not a string: still a string back
assert.equal(redact(42), "42");
assert.equal(redact(new Error("bad token=abc")), `Error: bad token=${M}`);

console.log("redact: ok");
