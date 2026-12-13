import { createServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

const port = Number(process.env.PORT || 4444);
const topics = new Map();
const httpServer = createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  response.end('local signaling ready');
});
const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

httpServer.on('upgrade', (request, socket, head) => {
  if (request.url !== '/') {
    socket.destroy();
    return;
  }
  webSocketServer.handleUpgrade(request, socket, head, client => {
    webSocketServer.emit('connection', client, request);
  });
});

webSocketServer.on('connection', client => {
  const subscribedTopics = new Set();
  const unsubscribe = topic => {
    const subscribers = topics.get(topic);
    subscribers?.delete(client);
    if (subscribers?.size === 0) topics.delete(topic);
    subscribedTopics.delete(topic);
  };

  client.on('message', raw => {
    let message;
    try { message = JSON.parse(raw.toString()); }
    catch { client.close(1003, 'Invalid JSON'); return; }

    if (message?.type === 'ping') {
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: 'pong' }));
      return;
    }

    if (message?.type === 'subscribe' || message?.type === 'unsubscribe') {
      for (const topic of Array.isArray(message.topics) ? message.topics : []) {
        if (typeof topic !== 'string' || topic.length < 1 || topic.length > 128) continue;
        if (message.type === 'unsubscribe') unsubscribe(topic);
        else {
          const subscribers = topics.get(topic) || new Set();
          subscribers.add(client);
          topics.set(topic, subscribers);
          subscribedTopics.add(topic);
        }
      }
      return;
    }

    if (message?.type === 'publish' && typeof message.topic === 'string'
      && message.topic.length > 0 && message.topic.length <= 128) {
      const subscribers = topics.get(message.topic);
      if (!subscribers) return;
      const forwarded = JSON.stringify({ ...message, clients: subscribers.size });
      for (const subscriber of subscribers) {
        if (subscriber.readyState === WebSocket.OPEN) subscriber.send(forwarded);
      }
    }
  });

  client.on('close', () => {
    for (const topic of [...subscribedTopics]) unsubscribe(topic);
  });
});

httpServer.listen(port, '127.0.0.1', () => {
  process.stdout.write(`Local signaling listening at ws://127.0.0.1:${port}\n`);
});
