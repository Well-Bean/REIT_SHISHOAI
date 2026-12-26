// UI の基本クラスの試験に使う、空の窓
const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => new BrowserWindow({ width: 900, height: 700 }).loadURL('about:blank'));
