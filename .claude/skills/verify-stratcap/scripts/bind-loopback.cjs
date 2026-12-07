// Preloaded into the backend by `launch`: makes it listen on 127.0.0.1 only.
// StratCap calls app.listen(port) with no host, which would answer on every network interface.
const net = require('net');
const LOCAL = '127.0.0.1';
const isWildcard = (host) => !host || host === '0.0.0.0' || host === '::' || host === '*';
const original = net.Server.prototype.listen;
net.Server.prototype.listen = function listenLocal() {
  const args = Array.from(arguments);
  const first = args[0];
  if (typeof first === 'number') {
    // listen(port[, host[, backlog]][, callback])
    if (typeof args[1] === 'string') { if (isWildcard(args[1])) args[1] = LOCAL; } else args.splice(1, 0, LOCAL);
  } else if (first && typeof first === 'object' && !first.path) {
    // listen({ port, host, … }[, callback])
    args[0] = Object.assign({}, first, { host: isWildcard(first.host) ? LOCAL : first.host });
  }
  return original.apply(this, args);
};
