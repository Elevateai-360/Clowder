# Mac "This PC" early check: steps for the tester

Thanks for helping. This takes about 20 minutes. You will build a tiny helper
program, run it in Terminal, press a few keys, and send back what Terminal
printed. Nothing here changes your Mac or your Clowder setup.

**Who needs the permission:** for this test, **Terminal** (not Clowder) needs
the Accessibility permission, because Terminal is the program that starts the
helper. In the real app it will be Clowder.

## 1. Build the helper

Open Terminal and paste:

```
cd ~/Data/Projects/Clowder/Clowder && git fetch --all && git checkout feat/mac-this-pc && git pull
```

If `checkout` fails, copy the error and send it to me (the remote on your
machine may have a different name). Then:

```
cd native/mac-computer && swift build -c release
```

If it says `swift` is missing, run `xcode-select --install`, wait for it to
finish, and run the build line again. When it ends without errors, check:

```
.build/release/clowder-computer --version
```

It should print a number.

## 2. Give Terminal Accessibility

1. Open System Settings, Privacy & Security, Accessibility.
2. Add Terminal with the + button if it isn't listed, and turn it on.
3. **Quit Terminal completely (Cmd+Q) and open it again.**
4. Go back to the helper folder:

```
cd ~/Data/Projects/Clowder/Clowder/native/mac-computer
```

(`1` in the commands below is a dummy process number. That's fine.)

## 3. Check A: does Esc get seen? (first Terminal window)

```
.build/release/clowder-computer watch 1 raw
```

It should print `ready raw`. If it prints `fallback` or `ready poll`, stop and
send me that output.

First open **Safari** with any web page. Now click on it and:

1. Press **Esc twice**.
2. Move the mouse around over Safari for a few seconds.
3. Click once somewhere in Safari.
4. Type a few letters.

Back in Terminal, look at the lines. They are one letter each:
`e` = Esc, `m` = mouse move, `c` = click, `k` = key.

**Send me:** all the lines printed, and tell me whether you saw `e` lines
(Esc), `m` lines (mouse), or both.

**If there were `m` lines but no `e` lines:**

1. Press Ctrl+C in Terminal to stop the helper.
2. System Settings, Privacy & Security, **Input Monitoring**: add Terminal and
   turn it on.
3. Quit Terminal (Cmd+Q), open it again, `cd` back to the helper folder (step 2),
   and run Check A once more. Send me that second output too.

Leave this watcher running for Check B (don't press Ctrl+C unless told).

## 4. Check B: the helper's own typing must not look like you (second window)

Open a **second Terminal window** (Cmd+N). Keep the first one visible, running
the watcher. In the second window:

```
cd ~/Data/Projects/Clowder/Clowder/native/mac-computer && .build/release/clowder-computer serve 1
```

Nothing prints; it waits for commands (Ctrl+C or Ctrl+D ends it later). Open
**TextEdit** and make a new document (if a file picker shows, click "New
Document"; Cmd+N also works). Then click back on the second Terminal
window and paste this line, then press Enter:

```
{"id":1,"op":"windows"}
```

It prints a list. Find the entry whose `"app"` is TextEdit, for example
`{"handle":3,"title":"Untitled","app":"TextEdit"}`, and note its `"handle"`
number (3 in that example; call it H). Replace H below with that number,
and paste this line, then press Enter:

```
{"id":2,"op":"focus","handle":H}
```

Now get ready to watch the first window (the watcher). Your own pasting and
pressing Enter are real keystrokes, so the watcher prints `k` lines for them.
That is expected. Paste this line, press Enter, then **keep your hands off the
keyboard and mouse for about 5 seconds** and look at the watcher window:

```
{"id":3,"op":"type","text":"hello"}
```

"hello" should appear in the TextEdit document. The helper types 5
characters. In the watcher, those should show as `u` lines or nothing, **not**
a burst of `k` lines after your Enter.

**Send me:** the output of both Terminal windows, and a note of where in the
watcher output you pressed Enter on the `type` line (for example, "the last `k`
before the quiet gap").

## 5. Check C: reading Safari (second window, same `serve`)

Open Safari with any web page. Run `{"id":1,"op":"windows"}` again and find a
Safari handle (call it S). Paste (with S replaced by the number):

```
{"id":4,"op":"read","handle":S}
```

**Send me:** roughly how many seconds it took to answer (a stopwatch is fine),
and the full answer (paste it), or at least how many items it listed.

## 6. Check D: typing odd characters and a shortcut (second window)

The `read` in Check C made Safari the helper's target, so first point it back
at TextEdit (use the TextEdit handle H from Check B; run `windows` again if
unsure):

```
{"id":7,"op":"focus","handle":H}
```

Then:

```
{"id":5,"op":"type","text":"Café 👍🏽 日本"}
```

**Send me:** exactly what appeared in TextEdit (a screenshot is best).

Then:

```
{"id":6,"op":"type","key":{"mods":["cmd"],"key":"a"}}
```

**Send me:** whether all the text in TextEdit became selected.

## 7. Finish

Press Ctrl+C (or Ctrl+D in the `serve` window) in both Terminal windows. Send me everything marked "Send me"
above. Also tell me your macOS version (Apple menu, About This Mac).

If any step gives an error you don't understand, copy it exactly and send it.
