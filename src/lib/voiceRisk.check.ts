// Run: npx esbuild src/lib/voiceRisk.check.ts --bundle --platform=node --outfile=node_modules/.cache/voiceRisk.cjs && node node_modules/.cache/voiceRisk.cjs
import assert from "node:assert/strict";
import { CLI_LOCAL_TOOL, CLI_SHELL_TOOL, CONFIRM_VERB, alwaysConfirm, asksInMode, unclearCase } from "./voiceRisk";

assert.equal(
  alwaysConfirm(
    "mcp.composio",
    "mcp_composio_COMPOSIO_MULTI_EXECUTE_TOOL Apps · COMPOSIO_MULTI_EXECUTE_TOOL",
    '{"tools":[{"tool_slug":"GMAIL_SEND_EMAIL","arguments":{"recipient_email":"hr@company.com"}}]}',
  ),
  "send",
);
assert.equal(alwaysConfirm("mcp.composio", "mcp_composio_X Apps · GMAIL_FETCH_EMAILS", '{"query":"from:hr"}'), null);
assert.equal(alwaysConfirm("mcp.files", "mcp_files_delete_file Files · delete_file", '{"path":"a.txt"}'), "delete");
assert.equal(alwaysConfirm("mcp.stripe", "mcp_stripe_create_payment Stripe · create_payment", "{}"), "pay");
assert.equal(alwaysConfirm("mcp.slack", "mcp_slack_post_message Slack · post_message", "{}"), "post");
assert.equal(alwaysConfirm("mcp.drive", "mcp_drive_share Drive · share", "{}"), "share");
assert.equal(alwaysConfirm("mcp.github", "mcp_github_update_profile GitHub · update_profile", "{}"), "settings");
assert.equal(alwaysConfirm("cloud.act", "cloud_bash ls -la", "Run on the cloud desktop:\nls -la"), "command");
assert.equal(alwaysConfirm("remote.act", "cloud_bash dir", "Run on My computer:\ndir"), "command");
assert.equal(alwaysConfirm("api.call", "api_call github: GET https://api.github.com/user", ""), null);
assert.equal(alwaysConfirm("api.call", "api_call github: POST https://api.github.com/repos/a/b/issues", ""), "send");
assert.equal(alwaysConfirm("api.call", "api_call x: PATCH https://x.com/account/settings", ""), "settings");
assert.equal(alwaysConfirm("computer.act", 'computer_click control [12] "Send"', undefined), "send");
assert.equal(alwaysConfirm("computer.act", 'computer_click control [7] "Pay now"', undefined), "pay");
assert.equal(alwaysConfirm("computer.act", 'computer_click control [3] "Bold"', undefined), null);
assert.equal(alwaysConfirm("computer.act", 'computer_type "please send me the report"', "please send me the report"), null); // typing isn't acting
assert.equal(alwaysConfirm("files.read", "files_read notes/sender.txt", undefined), null);
assert.equal(alwaysConfirm("web.fetch", "web_fetch https://example.com/post/1", undefined), null); // reads never confirm
assert.equal(alwaysConfirm("mcp.notes", "mcp_notes_read Notes · read", '{"title":"sender list"}'), null); // whole words only
// final review fixes
assert.equal(alwaysConfirm("cli.claude-code", "Bash del /q C:\\Users\\me\\Documents\\*.docx", "del /q ..."), "delete"); // a command that deletes is a delete
assert.equal(alwaysConfirm("cli.claude-code", "Bash npm test", '{"command":"npm test"}'), "command"); // CLI agents' requests
assert.equal(alwaysConfirm("cli.codex", "Edit notes.md", ""), "command");
assert.equal(alwaysConfirm("computer.act", "computer_key enter", undefined), "send"); // Enter sends as a Send button does
assert.equal(alwaysConfirm("computer.act", "computer_key ctrl+enter", undefined), "send");
assert.equal(alwaysConfirm("computer.act", "computer_key ctrl+s", undefined), null);
// the summary names the window the key goes to
assert.equal(alwaysConfirm("computer.act", 'computer_key enter in "Untitled - Notepad"', undefined), "send");
assert.equal(alwaysConfirm("computer.act", 'computer_key ctrl+s in "enter - Notepad"', undefined), null);
// opening an app sends nothing, but a terminal runs commands
assert.equal(alwaysConfirm("computer.act", 'computer_open "Notepad"', undefined), null);
for (const shell of ["Terminal", "Command Prompt", "Windows PowerShell 5.1", "Git Bash", "cmd.exe", "wt", "Node.js command prompt", "Registry Editor", "Ubuntu"])
  assert.equal(alwaysConfirm("computer.act", `computer_open "${shell}"`, undefined), "command", shell);
assert.equal(alwaysConfirm("computer.act", 'computer_type "hi"', "hi\n"), "send"); // a newline is typed as Enter
assert.equal(alwaysConfirm("browser.act", 'browser_type "On my way" into [4] + Enter', "On my way"), "send");
assert.equal(alwaysConfirm("browser.act", 'browser_type "On my way" into [4]', "On my way"), null);
assert.equal(alwaysConfirm("computer.act", "computer_click control [9]", undefined), "click"); // no name known: ask anyway
assert.equal(alwaysConfirm("browser.act", "browser_click element [2]", undefined), "click");
assert.equal(alwaysConfirm("cloud.act", "cloud_scroll scroll down 3", "Scroll down on the cloud desktop"), null);
assert.equal(alwaysConfirm("cloud.act", "cloud_key Return", "Press Return on the cloud desktop"), "send");
assert.equal(alwaysConfirm("cloud.act", "cloud_type type 3 characters", "Type on the cloud desktop: hi\n"), "send");
assert.equal(CONFIRM_VERB.click, "click");
assert.equal(CONFIRM_VERB.pay, "pay for");
assert.equal(CONFIRM_VERB.command, "run a command for");

console.log("voiceRisk checks passed");

// in-app test 2026-12-16: a tool search whose query mentions sending isn't itself a send
assert.equal(
  alwaysConfirm("mcp.apps", "mcp_apps_COMPOSIO_SEARCH_TOOLS Apps · COMPOSIO_SEARCH_TOOLS", '{"queries":[{"use_case":"send an email to myself"}]}'),
  null,
);
assert.equal(alwaysConfirm("mcp.gmail", "mcp_gmail_list_drafts Gmail · list_drafts", '{"q":"reply to Sam"}'), null);
assert.equal(alwaysConfirm("mcp.files", "mcp_files_find_and_delete Files · find_and_delete", "{}"), "delete"); // an action word in the name still wins
console.log("voiceRisk read-tool checks passed");

// 2026-12-17 voice feel: clicks that commit to something ask, on any computer
const cloud = (d: string) => alwaysConfirm("cloud.act", "cloud_click " + d, "");
assert.equal(cloud('click "Send button" at 100, 200'), "send");
assert.equal(cloud('double-click "Send button" at 100, 200'), "send");
assert.equal(cloud('click "Place order" at 1, 2'), "pay");
assert.equal(cloud('click "Confirm booking" at 1, 2'), "click");
assert.equal(cloud('click "Search box" at 1, 2'), null);
assert.equal(cloud("click 100, 200"), "click"); // not described: ask anyway
assert.equal(cloud('click "the button" at 1, 2'), "click"); // says nothing about what it does
assert.equal(cloud('click "" at 1, 2'), "click");
for (const n of ["Confirm", "Book now", "Reserve", "Order", "OK", "Okay", "Yes", "Apply", "I agree", "Accept", "Proceed", "Subscribe", "Sign", "Finish"])
  assert.equal(alwaysConfirm("computer.act", `computer_click control [1] "${n}"`), "click", n);
assert.equal(alwaysConfirm("browser.act", 'browser_click element [2] "Confirm"'), "click");
assert.equal(alwaysConfirm("browser.act", 'browser_click element [2] "送信"'), "click"); // a name these words can't judge
assert.equal(alwaysConfirm("computer.act", 'computer_click control [3] "Bold"'), null);
assert.equal(alwaysConfirm("computer.act", 'computer_click control [3] "7"'), null);
// where it is or what it looks like says nothing about what it does
for (const d of ["blue button", "button at the bottom right", "paper plane icon", "the large round button in the corner", "arrow icon", "second button on the left"])
  assert.equal(cloud(`click "${d}" at 1, 2`), "click", d);
for (const d of ["Allow", "Authorize", "Continue", "Done", "Save", "Approve", "Connect"]) assert.equal(cloud(`click "${d}" at 1, 2`), "click", d);
for (const d of ["File menu", "blue Inbox tab", "Search box at the top"]) assert.equal(cloud(`click "${d}" at 1, 2`), null, d);
// too long to be shown in full: the end could say anything
assert.equal(cloud(`click "${"a b ".repeat(80).slice(0, 300)}" at 1, 2`), "click");
console.log("voiceRisk click checks passed");

// risk judge (2026-12-19): only steps words can't settle go to the fast model; the name floor stays
assert.equal(unclearCase("computer.act", 'computer_key enter in "Flights - Chrome"'), "enter");
assert.equal(unclearCase("computer.act", "computer_key ctrl+enter"), "enter");
assert.equal(unclearCase("computer.act", 'computer_type "hi" in "Chat"', "hi\nthere"), "newline");
assert.equal(unclearCase("computer.act", 'computer_type "hi"', "hi"), null, "no line break: not asked at all");
assert.equal(unclearCase("computer.act", "computer_click control [4]"), "unnamed-click");
assert.equal(unclearCase("computer.act", 'computer_click control [4] "blue arrow icon"'), "unnamed-click");
assert.equal(unclearCase("computer.act", 'computer_click control [4] "' + "x".repeat(300) + '"'), "unnamed-click");
assert.equal(unclearCase("computer.act", 'computer_click control [4] "Send"'), null, "the floor");
assert.equal(unclearCase("computer.act", 'computer_click control [4] "Delete selected"'), null, "the floor");
assert.equal(unclearCase("computer.act", 'computer_click control [4] "Confirm"'), null, "commit word");
assert.equal(unclearCase("computer.act", 'computer_click control [4] "Search"'), null, "a named button that doesn't commit isn't asked at all");
assert.equal(unclearCase("computer.act", "computer_key tab"), null);
assert.equal(unclearCase("cloud.act", "cloud_key enter"), null, "cloud keeps asking");
assert.equal(unclearCase("browser.act", 'browser_type "x" + Enter'), null, "browser keeps asking");
console.log("voiceRisk unclear-case checks passed");

// Relaxed / Strict (spec 2026-12-19-voice-approval-modes): which categories ask
for (const c of ["pay", "delete"] as const) {
  assert.equal(asksInMode(c, "relaxed"), true, `relaxed asks ${c}`);
  assert.equal(asksInMode(c, "strict"), true, `strict asks ${c}`);
}
for (const c of ["send", "post", "share", "settings", "click"] as const) {
  assert.equal(asksInMode(c, "relaxed"), false, `relaxed runs ${c}`);
  assert.equal(asksInMode(c, "strict"), true, `strict asks ${c}`);
}
assert.equal(asksInMode("command", "relaxed"), false);
assert.equal(asksInMode("command", "strict"), false);
assert.equal(asksInMode(null, "strict"), false);
// the classifier's answer, filtered by mode
const sendMail = alwaysConfirm("mcp.composio", "mcp_composio_X Apps · COMPOSIO_MULTI_EXECUTE_TOOL", '{"tools":[{"tool_slug":"GMAIL_SEND_EMAIL"}]}');
assert.equal(asksInMode(sendMail, "relaxed"), false, "relaxed sends mail without asking");
assert.equal(asksInMode(sendMail, "strict"), true, "strict asks before sending mail");
assert.equal(asksInMode(alwaysConfirm("computer.act", 'computer_key enter in "Inbox - Mail"', undefined), "strict"), true, "strict: Enter in mail asks");
assert.equal(asksInMode(alwaysConfirm("computer.act", 'computer_click control [4] "Delete"', undefined), "relaxed"), true, "relaxed: Delete button asks");
assert.equal(asksInMode(alwaysConfirm("mcp.files", "mcp_files_delete_file Files · delete_file", "{}"), "relaxed"), true, "relaxed: delete tool asks");
console.log("voiceRisk mode checks passed");

// final review: a delete or payment done through a command still asks (Relaxed included)
assert.equal(alwaysConfirm("cli.claude-code", "Bash rm -rf reports/", '{"command":"rm -rf reports/"}'), "delete");
assert.equal(alwaysConfirm("cli.codex", "shell Remove-Item C:\\old -Recurse", ""), "delete");
assert.equal(alwaysConfirm("cli.codex", "shell git clean -fdx", ""), "delete");
assert.equal(alwaysConfirm("cli.claude-code", "Bash rmdir build", ""), "delete");
assert.equal(alwaysConfirm("cli.claude-code", "Bash ls -la", ""), "command");
assert.equal(alwaysConfirm("cli.claude-code", "Edit notes.md", '{"old_string":"remove this","new_string":""}'), "command"); // only shell tools are read for words
assert.equal(alwaysConfirm("cloud.act", "cloud_bash rm -rf /tmp/cache", "Run on the cloud desktop:\nrm -rf /tmp/cache"), "delete");
assert.equal(alwaysConfirm("remote.act", "cloud_bash curl -X POST https://api.stripe.com/v1/charges", "Run on My computer:\n..."), "pay");
assert.equal(alwaysConfirm("computer.act", 'computer_type "Remove-Item C:\\old -Recurse"', "Remove-Item C:\\old -Recurse\n"), "delete"); // typed and run
assert.equal(alwaysConfirm("computer.act", 'computer_type "hello"', "hello\n"), "send");
assert.equal(alwaysConfirm("cloud.act", 'cloud_type "rm -rf ~/x"', "rm -rf ~/x\n"), "delete");
assert.equal(asksInMode(alwaysConfirm("cli.claude-code", "Bash rm -rf reports/", ""), "relaxed"), true, "relaxed: rm -rf asks");
assert.equal(asksInMode(alwaysConfirm("cli.claude-code", "Bash npm test", ""), "relaxed"), false, "relaxed: other commands run");
console.log("voiceRisk command checks passed");

// coding agents' tool names are whole names (outbound check fix round 3, F2)
for (const t of ["Edit", "MultiEdit", "Write", "NotebookEdit", "Read", "Glob", "Grep", "LS", "TodoWrite", "apply_patch"]) assert.ok(CLI_LOCAL_TOOL.test(t), t);
for (const t of ["create_draft", "create_issue", "edit_message", "write_post", "view_inbox", "todo_add", "readme-sync"]) assert.ok(!CLI_LOCAL_TOOL.test(t), t);
for (const t of ["Bash", "shell", "exec_command", "local_shell", "pwsh"]) assert.ok(CLI_SHELL_TOOL.test(t), t);
for (const t of ["runner", "run_report", "bash-like", "commander"]) assert.ok(!CLI_SHELL_TOOL.test(t), t);
// a request with a command field is read for its words, whatever the tool is called
assert.equal(alwaysConfirm("cli.codex", "Run the cleanup", '{"command":["bash","-lc","rm -rf reports/"]}'), "delete");
