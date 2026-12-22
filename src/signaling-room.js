const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_TOPICS_PER_CLIENT = 32;
const MAX_CLIENTS_PER_ROOM = 64;

/**
 * Ephemeral y-webrtc signaling relay. It forwards only the room-encrypted
 * signaling envelopes and never stores document content or peer messages.
 */
export class SignalingRoom {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket upgrade required.', { status: 426 });
    }
    const activeClients = this.state.getWebSockets().filter(socket => socket.readyState === 1).length;
    if (activeClients >= MAX_CLIENTS_PER_ROOM) {
      return new Response('This collaboration room is full.', { status: 503 });
    }

    const [client, server] = Object.values(new WebSocketPair());
    server.serializeAttachment({ topics: [] });
    this.state.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket, rawMessage) {
    let text;
    if (typeof rawMessage === 'string') text = rawMessage;
    else if (rawMessage instanceof ArrayBuffer) text = new TextDecoder().decode(rawMessage);
    else if (ArrayBuffer.isView(rawMessage)) text = new TextDecoder().decode(rawMessage);
    else return socket.close(1003, 'Text messages only');

    if (new TextEncoder().encode(text).byteLength > MAX_MESSAGE_BYTES) return socket.close(1009, 'Message too large');

    let message;
    try { message = JSON.parse(text); }
    catch { return socket.close(1003, 'Invalid JSON'); }

    if (message?.type === 'ping') {
      socket.send(JSON.stringify({ type: 'pong' }));
      return;
    }

    const attachment = socket.deserializeAttachment() || { topics: [] };
    const topics = new Set(Array.isArray(attachment.topics) ? attachment.topics : []);

    if (message?.type === 'subscribe' || message?.type === 'unsubscribe') {
      if (!Array.isArray(message.topics)) return;
      for (const topic of message.topics.slice(0, MAX_TOPICS_PER_CLIENT)) {
        if (typeof topic !== 'string' || topic.length < 1 || topic.length > 128) continue;
        if (message.type === 'subscribe') topics.add(topic);
        else topics.delete(topic);
      }
      socket.serializeAttachment({ topics: [...topics].slice(0, MAX_TOPICS_PER_CLIENT) });
      return;
    }

    if (message?.type !== 'publish' || typeof message.topic !== 'string'
      || message.topic.length < 1 || message.topic.length > 128 || !topics.has(message.topic)) return;

    const subscribers = this.state.getWebSockets().filter(candidate => {
      if (candidate.readyState !== 1) return false;
      const subscribedTopics = candidate.deserializeAttachment()?.topics;
      return Array.isArray(subscribedTopics) && subscribedTopics.includes(message.topic);
    });
    const forwarded = JSON.stringify({ ...message, clients: subscribers.length });
    for (const subscriber of subscribers) {
      try { subscriber.send(forwarded); } catch { /* Closed sockets are removed by the runtime. */ }
    }
  }
}
