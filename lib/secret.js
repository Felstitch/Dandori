// Local secrets (provider API keys) without extra dependencies.
// Windows: encrypted with DPAPI for the current user through PowerShell's
// ConvertFrom-SecureString / ConvertTo-SecureString, so the stored text is useless to other users
// and other machines. Elsewhere: kept as-is in a file only the owner can read (accounts.json, 0600).
// Plain text only ever travels over stdin/stdout, never on a command line.
const { execFile } = require('child_process');
const path = require('path');

const PS = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe';

function ps(script, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 30000, maxBuffer: 1 << 20 }, (err, stdout) => {
        if (err) return reject(new Error('Windows could not ' + (script.includes('ConvertFrom-SecureString') ? 'encrypt' : 'decrypt') + ' the key.'));
        resolve(String(stdout).trim());
      });
    // if PowerShell fails to start or exits early, the write fails (EPIPE); execFile's callback reports it, and an
    // unhandled stream error would otherwise crash the server
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const ENCRYPT = "$ErrorActionPreference='Stop'; $p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())); ConvertTo-SecureString -String $p -AsPlainText -Force | ConvertFrom-SecureString";
const DECRYPT = "$ErrorActionPreference='Stop'; $s=ConvertTo-SecureString -String ([Console]::In.ReadToEnd().Trim()); $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { $p=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))";

async function protect(plain) {
  if (typeof plain !== 'string' || !plain) throw new Error('Nothing to store.');
  if (process.platform !== 'win32') return { scheme: 'file', data: plain };
  const data = await ps(ENCRYPT, Buffer.from(plain, 'utf8').toString('base64'));
  if (!/^[0-9a-f]+$/i.test(data)) throw new Error('Windows could not encrypt the key.');
  return { scheme: 'dpapi', data };
}

async function reveal(box) {
  if (!box || !box.data) throw new Error('No key stored.');
  if (box.scheme === 'file') return box.data;
  if (box.scheme === 'dpapi') {
    if (process.platform !== 'win32') throw new Error('This key was encrypted on Windows; enter it again on this computer.');
    return Buffer.from(await ps(DECRYPT, box.data), 'base64').toString('utf8');
  }
  throw new Error('Unknown key storage.');
}

module.exports = { protect, reveal };
