// A CAN bus between boards (WasmBoard, mcu/board/can.c) and klippy, for
// printers whose boards sit on one: the Sovol M1D's seven, joined by the
// USB-to-CAN bridge on its `mcu` board. Klippy's end is Linux's can0:
// python-can sockets, here opens of /dev/can0 (py/m1d/pyodide/can.py), each
// with its filter. Plain JS, for the page and for Node.
//
// A frame is Linux's struct can_frame, 16 bytes: the id (32 bit), the
// length, 3 bytes of padding, the data.
//
// This file may be distributed under the terms of the GNU GPLv3 license.

const FRAME = 16, EAGAIN = 6, POLLIN = 1, POLLOUT = 4;

export class CanBus {
  /**
   * @param {{ name: string, readTx(): Uint8Array, writeRx(b: Uint8Array): number }[]} boards
   */
  constructor(boards) {
    this.boards = boards;
    this.sockets = new Set();
    this.off = new Set();  // boards whose cable is out
    this.into = new Map(boards.map((b) => [b, []])); // frames a board had no room for
    this.frames = 0;
  }

  /** Klippy's can0 */
  register(FS, path = '/dev/can0') {
    const bus = this;
    const dev = FS.makedev(65, 1);
    FS.registerDevice(dev, {
      open(stream) { stream.can = { q: [], at: 0, filters: [] }; bus.sockets.add(stream.can); },
      close(stream) { bus.sockets.delete(stream.can); },
      read(stream, buffer, offset, length) {
        const s = stream.can;
        if (s.at >= s.q.length || length < FRAME) throw new FS.ErrnoError(EAGAIN);
        buffer.set(s.q[s.at++], offset);
        if (s.at === s.q.length) { s.q.length = 0; s.at = 0; }
        return FRAME;
      },
      write(stream, buffer, offset, length) {
        for (let i = 0; i + FRAME <= length; i += FRAME) bus.send(buffer.slice(offset + i, offset + i + FRAME), null);
        return length;
      },
      poll(stream) { return POLLOUT | (stream.can.at < stream.can.q.length ? POLLIN : 0); },
    });
    FS.mkdev(path, dev);
    this.FS = FS;
  }

  /** A socket's filter: the frames it gets */
  filter(fd, id, mask) {
    this.FS.getStream(fd).can.filters.push([id, mask]);
  }

  /** One frame onto the bus, from a board or (null) from klippy; true: klippy gets it */
  send(frame, from) {
    this.frames++;
    for (const b of this.boards) if (b !== from && !this.off.has(b.name)) this._put(b, frame);
    return from ? this.toKlippy(frame) : false;
  }

  /** A frame for klippy's sockets; true: one of them takes it */
  toKlippy(frame) {
    const id = frame[0] | (frame[1] << 8) | (frame[2] << 16) | (frame[3] << 24);
    let mine = false;
    for (const s of this.sockets) {
      if (s.filters.length && !s.filters.some(([i, m]) => !((id ^ i) & m))) continue;
      s.q.push(frame);
      mine = true;
    }
    return mine;
  }

  _put(board, frame) {
    const held = this.into.get(board);
    if (held.length || !board.writeRx(frame)) held.push(frame);
  }

  /** The boards' frames since the last run to the others and to klippy; true: klippy got some */
  route() {
    let mine = false;
    for (const b of this.boards) {
      const held = this.into.get(b);
      while (held.length && b.writeRx(held[0])) held.shift();
      if (!b.txPending()) continue;
      const tx = b.readTx();
      if (this.off.has(b.name)) continue;
      for (let i = 0; i + FRAME <= tx.length; i += FRAME) mine = this.send(tx.subarray(i, i + FRAME), b) || mine;
    }
    return mine;
  }

  /** Whether klippy has frames it hasn't read */
  unread() {
    for (const s of this.sockets) if (s.at < s.q.length) return true;
    return false;
  }
}
