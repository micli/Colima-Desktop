// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
const net = require('node:net');

const action = process.argv[2];
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  input += chunk;
  if (input.length > 65536) process.exit(1);
});
process.stdin.on('end', () => {
  const socket = net.createConnection(process.env.COLIMA_HUB_SOCKET);
  let response = '';
  socket.setTimeout(5000, () => socket.destroy());
  socket.on('connect', () => socket.end(JSON.stringify({ action, input, nonce: process.env.COLIMA_HUB_NONCE })));
  socket.on('data', (chunk) => {
    response += chunk;
    if (response.length > 65536) socket.destroy();
  });
  socket.on('end', () => {
    try {
      const result = JSON.parse(response);
      if (typeof result.output === 'string') process.stdout.write(result.output);
      process.exitCode = result.ok === true ? 0 : 1;
    } catch {
      process.exitCode = 1;
    }
  });
  socket.on('error', () => { process.exitCode = 1; });
  socket.on('close', (hadError) => { if (hadError || !response) process.exitCode = 1; });
});
