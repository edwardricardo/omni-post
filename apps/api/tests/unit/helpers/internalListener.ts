/**
 * @file internalListener.ts
 * @description A listener on the loopback interface that counts who connects and answers nobody:
 *   the internal address of the suites that hold that a request to one is never sent. It counts
 *   connections and not requests, so an `https` address is counted before any handshake.
 * @layer infrastructure
 */
import { createServer, type AddressInfo } from "node:net";

/** The listener of a case. */
export interface InternalListener {
  /** `127.0.0.1` and the port, as a URL's authority. */
  readonly authority: string;
  /** The port, for a case that names the address another way. */
  readonly port: number;
  /** How many connections were opened to it. */
  connections(): number;
  close(): Promise<void>;
}

/**
 * @function openInternalListener
 * @description Opens the listener on a free port.
 * @returns The listener, ready until it is closed
 */
export async function openInternalListener(): Promise<InternalListener> {
  let opened = 0;
  const server = createServer((socket) => {
    opened += 1;
    socket.on("error", () => undefined);
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    authority: `127.0.0.1:${port}`,
    port,
    connections: () => opened,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
