'use strict';

// Builds the command line that runs or builds one program in a terminal.
//
// The engine takes the file as its first argument: `oskel <file.oskl>` runs it on
// the VM, and `oskel build <file.oskl>` hands it to `oskelc`, which writes a
// native binary beside the source. A terminal is a shell, not an argument array,
// so the paths are quoted here; `quote` is the only part that knows the platform.
//
// No `vscode` import, so `node --test` covers it.

const KINDS = ['run', 'build'];

// A POSIX shell closes a single quote by ending the string, escaping one quote
// and reopening it; cmd.exe and PowerShell take double quotes, and a double
// quote cannot appear in a Windows path at all.
function quote(value, platform) {
  if (platform === 'win32') return `"${value}"`;
  return `'${String(value).split("'").join("'\\''")}'`;
}

function commandFor(kind, binary, file, platform = process.platform) {
  if (!KINDS.includes(kind)) throw new Error(`unknown kind '${kind}'`);
  const parts = [quote(binary, platform)];
  if (kind === 'build') parts.push('build');
  parts.push(quote(file, platform));
  return parts.join(' ');
}

module.exports = { KINDS, quote, commandFor };
