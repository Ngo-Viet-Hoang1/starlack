import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { createTestApp } from './app.js';

export async function createListeningTestApp(): Promise<{
  app: INestApplication;
  url: string;
}> {
  const app = await createTestApp();
  await app.listen(0);
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, url: `http://127.0.0.1:${port}` };
}

export interface SessionReady {
  channelIds: string[];
}

export interface ConnectOptions {
  token?: string;
  bearerHeader?: string;
}

function openSocket(url: string, options: ConnectOptions): Socket {
  return io(url, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    auth: options.token ? { token: options.token } : {},
    extraHeaders: options.bearerHeader
      ? { Authorization: `Bearer ${options.bearerHeader}` }
      : {},
  });
}

// Resolves only after the server finished joining rooms (session:ready).
export function connectSocket(
  url: string,
  options: ConnectOptions,
): Promise<{ socket: Socket; ready: SessionReady }> {
  const socket = openSocket(url, options);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('Timed out waiting for session:ready'));
    }, 3000);
    socket.once('session:ready', (ready: SessionReady) => {
      clearTimeout(timer);
      resolve({ socket, ready });
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      socket.close();
      reject(error);
    });
  });
}

// Resolves with the errorCode sent by the server's handshake middleware.
export function expectConnectRejected(
  url: string,
  options: ConnectOptions,
): Promise<string | undefined> {
  const socket = openSocket(url, options);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('Expected connect_error but none arrived'));
    }, 3000);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.close();
      reject(new Error('Socket connected but should have been rejected'));
    });
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      socket.close();
      resolve(
        (error as Error & { data?: { errorCode?: string } }).data?.errorCode,
      );
    });
  });
}

export function waitForEvent<T>(
  socket: Socket,
  event: string,
  timeoutMs = 2000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for "${event}"`));
    }, timeoutMs);
    function handler(payload: T): void {
      clearTimeout(timer);
      resolve(payload);
    }
    socket.once(event, handler);
  });
}

export function expectNoEvent(
  socket: Socket,
  event: string,
  windowMs = 300,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const handler = (): void => {
      clearTimeout(timer);
      reject(new Error(`Unexpected "${event}" event`));
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, windowMs);
    socket.once(event, handler);
  });
}
