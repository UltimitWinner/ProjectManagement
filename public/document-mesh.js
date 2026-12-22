import Peer from 'simple-peer';

const SIGNALS = 'document-direct-peer-signals';

/** A small authenticated WebRTC mesh whose signaling is carried by the already encrypted Yjs room. */
export class DocumentPeerMesh {
  constructor(doc, identity, verifyIdentity, verifySignal, onPeer, shouldConnect = () => true) {
    this.doc = doc;
    this.identity = identity;
    this.verifyIdentity = verifyIdentity;
    this.verifySignal = verifySignal;
    this.onPeer = onPeer;
    this.shouldConnect = shouldConnect;
    this.participants = doc.getMap('document-direct-peer-roster');
    this.signals = doc.getMap(SIGNALS);
    this.connections = new Map();
    this.processing = new Set();
    this.enabled = false;
    this.onParticipantsChanged = () => this.syncParticipants();
    this.onSignalsChanged = () => this.processSignals();
    this.participants.observe(this.onParticipantsChanged);
    this.signals.observe(this.onSignalsChanged);
    this.syncParticipants();
    this.processSignals();
  }

  publish(identityRecord) {
    this.participants.set(this.identity.id, identityRecord);
    this.syncParticipants();
  }

  start() {
    this.enabled = true;
    this.syncParticipants();
    this.processSignals();
  }

  async syncParticipants() {
    if (!this.enabled) return;
    for (const [id, record] of this.participants.entries()) {
      if (id === this.identity.id || this.connections.has(id)) continue;
      try {
        if (!this.shouldConnect(record)) continue;
        if (await this.verifyIdentity(record) !== true) continue;
        if (this.identity.id.localeCompare(id) < 0) this.createOfferer(id, record);
      } catch { /* Ignore unverified roster entries. */ }
    }
    this.processSignals();
  }

  createOfferer(id, record) {
    if (this.connections.has(id)) return;
    const attempt = crypto.randomUUID();
    const peer = new Peer({ initiator: true, trickle: false });
    this.bindPeer(id, record, attempt, peer);
  }

  bindPeer(id, record, attempt, peer) {
    const connection = { id, record, attempt, peer, role: this.identity.id.localeCompare(id) < 0 ? 'offerer' : 'answerer' };
    this.connections.set(id, connection);
    peer.on('signal', signal => {
      const kind = signal.type === 'offer' ? 'offer' : signal.type === 'answer' ? 'answer' : null;
      if (!kind) return;
      const envelope = { version: 1, attempt, kind, from: this.identity.id, to: id, signer: this.identity.publicKey, signal };
      this.identity.sign(envelope).then(signature => {
        envelope.signature = signature;
        this.signals.set(`${kind}:${attempt}`, envelope);
      }).catch(() => peer.destroy());
    });
    this.onPeer?.({ id, record, peer, attempt });
    peer.on('close', () => { if (this.connections.get(id)?.peer === peer) this.connections.delete(id); });
    peer.on('error', () => { if (this.connections.get(id)?.peer === peer) this.connections.delete(id); });
  }

  processSignals() {
    if (!this.enabled) return;
    for (const [key, envelope] of this.signals.entries()) {
      if (!envelope || envelope.to !== this.identity.id || this.processing.has(key)) continue;
      this.processing.add(key);
      this.handleSignal(key, envelope).catch(() => {}).finally(() => this.processing.delete(key));
    }
  }

  async handleSignal(key, envelope) {
    if (envelope.version !== 1 || !['offer', 'answer'].includes(envelope.kind)
      || typeof envelope.attempt !== 'string' || !/^[0-9a-f-]{36}$/i.test(envelope.attempt)
      || !envelope.signal || envelope.signal.type !== envelope.kind
      || JSON.stringify(envelope.signal).length > 20000 || typeof envelope.signature !== 'string') return;
    const known = this.participants.get(envelope.from);
    if (!known || JSON.stringify(known.publicKey) !== JSON.stringify(envelope.signer) || !await this.verifyIdentity(known)) return;
    const shouldOffer = this.identity.id.localeCompare(envelope.from) < 0;
    if ((envelope.kind === 'offer' && shouldOffer) || (envelope.kind === 'answer' && !shouldOffer)) return;
    const signed = { ...envelope };
    delete signed.signature;
    if (!await this.verifySignal(known, signed, envelope.signature)) return;
    let connection = this.connections.get(envelope.from);
    if (envelope.kind === 'offer') {
      if (connection?.attempt === envelope.attempt) return;
      connection?.peer.destroy();
      const peer = new Peer({ initiator: false, trickle: false });
      this.bindPeer(envelope.from, known, envelope.attempt, peer);
      connection = this.connections.get(envelope.from);
      peer.signal(envelope.signal);
      this.signals.delete(key);
    } else if (connection?.role === 'offerer' && connection.attempt === envelope.attempt) {
      connection.peer.signal(envelope.signal);
    }
    if (envelope.kind === 'answer') this.signals.delete(key);
  }

  destroy() {
    this.participants.unobserve(this.onParticipantsChanged);
    this.signals.unobserve(this.onSignalsChanged);
    this.connections.forEach(connection => connection.peer.destroy());
    this.connections.clear();
  }
}
