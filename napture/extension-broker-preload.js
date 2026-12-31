'use strict';

// Preload for the hidden extension page Napture keeps open while an extension
// holds the proxy permission. The page itself (extension-proxy.js) reads the
// extension's chrome.proxy storage record and forwards it here so the main
// process can apply it with session.setProxy(), and forwards proxy auth
// challenges into the extension's service worker.

const { contextBridge, ipcRenderer } = require('electron');

let authHandler = null;
const queuedRequests = [];

function reply(requestId, response) {
  try {
    ipcRenderer.send('extensions:proxy-auth-response', {
      requestId: requestId === undefined ? null : requestId,
      response: response && typeof response === 'object' ? response : null
    });
  } catch (e) {}
}

function runAuthRequest(payload) {
  const requestId = payload && payload.id;
  if (typeof authHandler !== 'function') {
    reply(requestId, null);
    return;
  }
  let replied = false;
  const respond = (response) => {
    if (replied) return;
    replied = true;
    reply(requestId, response);
  };
  try {
    authHandler(payload, respond);
  } catch (e) {
    respond(null);
  }
}

contextBridge.exposeInMainWorld('__naptureExtensionBroker', {
  reportProxy(value) {
    try {
      ipcRenderer.send('extensions:broker-proxy-settings', value && typeof value === 'object' ? value : null);
    } catch (e) {}
  },
  onAuthRequest(handler) {
    if (typeof handler !== 'function') return;
    authHandler = handler;
    while (queuedRequests.length) runAuthRequest(queuedRequests.shift());
  }
});

ipcRenderer.on('extensions:proxy-auth-request', (event, payload) => {
  const request = {
    id: payload && payload.id,
    details: payload && payload.details && typeof payload.details === 'object' ? payload.details : {}
  };
  if (typeof authHandler === 'function') runAuthRequest(request);
  else queuedRequests.push(request);
});
