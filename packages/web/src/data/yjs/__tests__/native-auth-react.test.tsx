// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Server } from '@hocuspocus/server';
import * as React from 'react';
import * as Y from 'yjs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { CollabSocketProvider, _resetCollabSocketForTests } from '@web/data/yjs/collab-socket';
import { useSocket } from '@web/data/yjs/use-socket';
import { ProjectTextResults } from '@web/pages/project/ProjectTextResults';
import { TextResultsOpenButton } from '@web/features/text-results/text-results-context';

// Node's native ws transport supplies browser events without jsdom's network adapter.
vi.mock('@web/data/yjs/chunking-websocket', async () => {
  const { default: WebSocket } = await import('ws');
  return { ChunkingWebSocket: WebSocket };
});

const run = { id: 'saved-run', spaceId: 'source-document', tool: 'polish', status: 'completed', createdAt: '2026-11-30T00:00:00Z', finishedAt: '2026-11-30T00:01:00Z', options: {}, result: 'Original private saved result', knownUsage: null };
vi.mock('@web/data/api/text-tools', () => ({ textToolsApi: { listRuns: async () => ({ runs: [run], hasMore: false, nextCursor: null }), getRun: async () => run } }));
// Result rendering is independent of the real connection and result-controller boundary.
vi.mock('@web/spaces/document/DocumentAiDialog', () => ({ DocumentAiResultPreview: ({ text }: { text: string }) => <p data-testid='native-private-result'>{text}</p> }));

it('clears a visible saved result when the installed provider receives a real native auth close', async () => {
  let rejectUpgrade = false;
  const server = new Server({ address: '127.0.0.1', port: 0, quiet: true, stopOnSignals: false,
    onAuthenticate: async () => ({ userId: 'native-actor' }),
    onUpgrade: async ({ socket }) => {
      if (!rejectUpgrade) return;
      socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      throw undefined;
    },
  });
  await server.listen();
  const port = server.address.port;
  const resourceFile = join(tmpdir(), 'backoffice189-r1-client-native-react-resources.jsonl');
  appendFileSync(resourceFile, `${JSON.stringify({ event: 'listen', pid: process.pid, port, cwd: process.cwd(), argv: process.argv, at: Date.now(), timeoutMs: 20_000 })}\n`);
  const doc = new Y.Doc();
  let mounted: ReturnType<typeof render> | undefined;
  /** The same read admission the real Project shell supplies to its record controller. */
  function Project(): React.JSX.Element {
    const current = useSocket({ name: 'project-native/meta', doc });
    return <TooltipProvider><span data-testid='native-status'>{current.status}</span><span data-testid='native-write'>{current.writeAccess}</span><ProjectTextResults projectId='native-project' userId='native-actor' currentDocumentId={null} readable={current.status !== 'authFailed'} spaces={[]} provider={current.provider}><TextResultsOpenButton /></ProjectTextResults></TooltipProvider>;
  }
  try {
    mounted = render(<CollabSocketProvider userId='native-actor' url={`ws://127.0.0.1:${port}/`}><Project /></CollabSocketProvider>);
    await waitFor(() => expect(screen.getByTestId('native-status')).toHaveTextContent('connected'), { timeout: 5_000 });
    fireEvent.click(screen.getByTestId('project-text-records'));
    fireEvent.click(await screen.findByTestId('text-record-row'));
    expect(await screen.findByTestId('native-private-result')).toHaveTextContent(run.result);
    rejectUpgrade = true;
    await act(async () => {
      const document = server.hocuspocus.documents.get('project-native/meta');
      if (!document) throw new Error('The real provider did not attach its document');
      for (const connection of document.connections.keys()) connection.webSocket.close(4401, 'Session ended');
    });
    await waitFor(() => expect(screen.getByTestId('native-status')).toHaveTextContent('authFailed'), { timeout: 5_000 });
    expect(screen.getByTestId('native-write')).toHaveTextContent('denied');
    await waitFor(() => expect(screen.queryByTestId('native-private-result')).toBeNull());
  } finally {
    mounted?.unmount(); _resetCollabSocketForTests(); doc.destroy();
    await server.destroy();
    appendFileSync(resourceFile, `${JSON.stringify({ event: 'closed', pid: process.pid, port, at: Date.now() })}\n`);
  }
}, 20_000);
