// Desktop automation should neither cover the user's desktop nor take focus.
// Keep the compositor running for screen and timing checks in a real window.
function quietWindow(win) {
  win.setOpacity(0);
  win.setSkipTaskbar(true);
  win.setIgnoreMouseEvents(true);
  win.webContents.setBackgroundThrottling(false);
  win.show = () => win.showInactive();
}
function quietDesktop() {
  const { app, dialog } = require("electron");
  dialog.showErrorBox = (title,message) => { console.error(title,message);app.exit(1); };
  app.on("browser-window-created", (_,win) => quietWindow(win));
}
module.exports={quietDesktop,quietWindow};
