# Mac "This PC" test: steps for the tester

Thanks for helping. This is about 30 minutes. Use the **installed** Clowder app
we sent you (not a build from source). Record your screen the whole time.

Before you start: put the app in Applications, open it (first time: right-click,
Open, or "Open Anyway" in System Settings > Privacy & Security), and sign in.
Open a chat with an agent that can use "This PC".

## The checks

1. **Grant permission.** Ask the agent: "list my windows". A card should appear
   asking for Accessibility. Click **Open System Settings**, switch Clowder on
   under Privacy & Security > Accessibility. Expect: the card goes away and the
   agent lists your open windows.
2. **List windows.** Ask again. Expect: your real windows with their app names,
   and no Clowder window refused or missing for odd reasons.
3. **Open TextEdit.** Say "open TextEdit". Expect: TextEdit opens and the agent
   sees its window.
4. **Type text.** Ask it to type "Hello, this is a test" in TextEdit. Expect:
   the text appears there.
5. **Emoji and accents.** Ask it to type `Café 👍🏽 日本`, then a new line, then
   `next line`. Expect: exactly that, with the emoji, accents and Japanese
   intact, and "next line" on its own line.
6. **Shortcut.** Ask it to press cmd+s in TextEdit. Expect: the Save dialog
   opens. Cancel it.
7. **Click a button.** Ask it to open System Settings and click a button there
   (for example "Wi-Fi" or a sidebar item). Expect: the click happens.
8. **Pause video, Safari.** Play any YouTube video in Safari. Ask the agent to
   pause it using the Pause button. Expect: it pauses. Repeat in Chrome.
9. **Clowder's own window.** Ask the agent to click something in Clowder's own
   window. Expect: it refuses.
10. **Click Clowder, then type.** Click on Clowder's window yourself, then ask
    the agent to type something in TextEdit. Expect: TextEdit comes to the
    front and the text goes there; nothing is typed into Clowder.
11. **Mouse pauses typing.** Ask it to type a long text into TextEdit and move
    the mouse while it types. Expect: typing pauses while you move, then goes on.
12. **Esc twice stops the run.** Start a long task, switch to another app, press
    Esc twice quickly. Expect: the run stops. Note whether this works with
    Accessibility alone, or whether the Mac asks for something else too (Input
    Monitoring).
13. **Take permission away mid-run.** Start a task. In System Settings >
    Accessibility switch Clowder off. Expect: the agent's next action fails with
    the message about Accessibility permission. Switch it back on and ask again.
    Expect: it works **without restarting** Clowder.
14. **Update and re-grant.** Install a newer build over the old one (when we
    send it), open it, try a This PC action. Expect: it may ask for permission
    again; after granting, it works.

## What to send back

- The screen recording.
- The file `~/Library/Application Support/Clowder/startup.log`.
- A line for any step that didn't match "Expect".
