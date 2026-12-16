'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('gameHost', {
  read: () => ipcRenderer.invoke('game:read'),
  getAppearance: () => ipcRenderer.invoke('game:appearance'),
  startRun: (id,opts) => ipcRenderer.invoke('game:start-run', id, opts),
  setCycle: (enabled,id) => ipcRenderer.invoke('game:set-cycle', enabled, id),
  getBattleFrames: () => ipcRenderer.invoke('game:battle-frames'),
  reportBossDefeated: () => ipcRenderer.invoke('game:boss-defeated'),
  enemyAttack: damage => ipcRenderer.invoke('game:enemy-attack', damage),
  abortRun: () => ipcRenderer.invoke('game:abort-run'),
  buy: uid => ipcRenderer.invoke('game:buy', uid),
  sell: (uid,amount) => ipcRenderer.invoke('game:sell', uid, amount),
  use: uid => ipcRenderer.invoke('game:use', uid),
  collectDrop: () => ipcRenderer.invoke('game:collect-drop'),
  qaDrop: rarity => ipcRenderer.invoke('game:qa-drop', rarity),
  setAutoUse: (enabled,thresholds) => ipcRenderer.invoke('game:auto-use', enabled, thresholds),
  expandBag: () => ipcRenderer.invoke('game:expand-bag'),
  buyStack: (uid,amount) => ipcRenderer.invoke('game:buy-stack', uid, amount),
  fuse: (uidA,uidB) => ipcRenderer.invoke('game:fuse', uidA, uidB),
  equip: uid => ipcRenderer.invoke('game:equip', uid),
  unequip: slot => ipcRenderer.invoke('game:unequip', slot),
  forceComplete: () => ipcRenderer.invoke('game:force-complete'),
  grantExp: n => ipcRenderer.invoke('game:qa-grant-exp', n),
  grantGold: n => ipcRenderer.invoke('game:qa-grant-gold', n),
  onChange: fn => ipcRenderer.on('game:changed', (_e, state) => fn(state)),
  onBattleStart: fn => ipcRenderer.on('battle:start', (_e, state) => fn(state)),
  onBattleEnd: fn => ipcRenderer.on('battle:end', () => fn()),
  onEvent: fn => ipcRenderer.on('voice:command', (_e, value) => {
    const type = typeof value?.type === 'string' ? value.type : '';
    if (type.startsWith('game:') || type === 'persona-change' || type === 'outfit-change') fn(value);
  }),
  getPetState: () => ipcRenderer.invoke('pet:state'),
  onPetState: fn => ipcRenderer.on('voice:command', (_e, value) => {
    if (value?.type === 'pet:state-changed') fn(value.stats);
  }),
  close: () => ipcRenderer.send('game:close'),
  dragStart: (x,y) => ipcRenderer.send('panel:drag-start',x,y),
  dragMove: (x,y) => ipcRenderer.send('panel:drag-move',x,y),
  dragEnd: () => ipcRenderer.send('panel:drag-end'),
  battleMinimize: () => ipcRenderer.send('battle:minimize'),
  battleDragStart: (x,y) => ipcRenderer.send('panel:drag-start',x,y),
  battleDragMove: (x,y) => ipcRenderer.send('panel:drag-move',x,y),
  battleDragEnd: () => ipcRenderer.send('panel:drag-end'),
});
