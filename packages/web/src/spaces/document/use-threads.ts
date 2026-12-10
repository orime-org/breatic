// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { ThreadData } from '@blocknote/core/comments';
import type { YjsThreadStore } from '@blocknote/core/yjs';
import * as React from 'react';

/**
 * A thread store's threads, kept current from it; none while there is no store.
 * @param store - The store, or null.
 * @returns The threads.
 * @throws {never} Never.
 */
export function useThreads(store: YjsThreadStore | null): ThreadData[] {
  const [threads, setThreads] = React.useState<ThreadData[]>(() => (store === null ? [] : [...store.getThreads().values()]));
  React.useEffect(() => {
    if (store === null) {
      setThreads([]);
      return undefined;
    }
    setThreads([...store.getThreads().values()]);
    return store.subscribe((all) => setThreads([...all.values()]));
  }, [store]);
  return threads;
}
