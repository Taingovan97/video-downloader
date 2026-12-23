import { readFileSync } from 'node:fs'
const { key } = JSON.parse(readFileSync(new URL('./identity.json', import.meta.url), 'utf8'))

/** @param {boolean} fixture Only fixture builds may touch the loopback test server without asking. */
export const manifest = fixture => ({
  manifest_version: 3,
  name: fixture ? 'StreamCatch (fixture build)' : 'StreamCatch',
  version: '0.1.0',
  description: 'Download videos you are allowed to save, in the quality you choose.',
  minimum_chrome_version: '127',
  key, // public key: keeps the extension ID stable so the native host can name it
  background: { service_worker: 'background.js' },
  action: { default_title: 'StreamCatch', default_popup: 'popup.html' },
  permissions: ['nativeMessaging', 'scripting', 'storage', 'webRequest', 'activeTab'],
  optional_host_permissions: ['http://*/*', 'https://*/*'],
  ...(fixture ? { host_permissions: ['http://127.0.0.1/*'] } : {}),
})
