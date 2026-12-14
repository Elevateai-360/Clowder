/** One explicit, short-lived display-audio grant for the trusted app window. */
function installMeetingCapture({ ipcMain, desktopCapturer, powerSaveBlocker, getWindow, platform = process.platform }) {
  let owner = null, grantUntil = 0, blocker = null, previousThrottle = true;
  const stop = () => {
    grantUntil = 0;
    if (owner && !owner.isDestroyed()) owner.setBackgroundThrottling(previousThrottle);
    owner = null;
    if (blocker !== null && powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
    blocker = null;
  };
  const trusted = (event) => {
    const wc = getWindow()?.webContents;
    return wc && event.sender === wc && event.senderFrame === wc.mainFrame;
  };
  ipcMain.handle("meetings:arm-capture", (event, computerAudio) => {
    if (!trusted(event)) throw Error("Meeting recording must be started from Clowder.");
    if (computerAudio && platform !== "win32") throw Error("Computer audio capture currently requires Windows. Choose microphone only.");
    if (owner) throw Error("Stop the current recording first.");
    owner = event.sender; previousThrottle = owner.getBackgroundThrottling();
    owner.setBackgroundThrottling(false);
    grantUntil = computerAudio ? Date.now() + 30_000 : 0;
    blocker = powerSaveBlocker.start("prevent-app-suspension");
  });
  ipcMain.handle("meetings:capture-done", (event) => { if (trusted(event)) stop(); });
  return {
    allowed: (wc) => !!owner && wc === owner,
    active: (wc) => !!owner && wc === owner,
    attach(win) {
      const wc = win.webContents;
      wc.session.setDisplayMediaRequestHandler(async (request, callback) => {
        const frame = request.frame, main = wc.mainFrame;
        if (wc !== owner || grantUntil < Date.now() || !request.audioRequested || !frame || frame.routingId !== main.routingId || frame.processId !== main.processId) { callback({}); return; }
        grantUntil = 0;
        try {
          const screens = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
          if (wc !== owner || !screens.length) { callback({}); return; }
          callback({ video: screens[0], audio: "loopback" });
        } catch { callback({}); }
      });
      wc.on("render-process-gone", () => { if (wc === owner) stop(); });
      wc.on("destroyed", () => { if (wc === owner) stop(); });
      wc.on("did-start-navigation", (_e, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace && wc === owner) stop(); });
    },
  };
}
module.exports = { installMeetingCapture };
