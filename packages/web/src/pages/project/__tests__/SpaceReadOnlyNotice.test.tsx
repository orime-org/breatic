// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { SpaceReadOnlyNotice } from '@web/pages/project/SpaceReadOnlyNotice';
import { SpaceConnection } from '@web/pages/project/OpenSpace';
import { DOC_NAME_BUILDERS } from '@web/data/yjs/space-connection';
import type { SpaceType } from '@breatic/shared';
import { setLocale } from '@breatic/shared';
import { _resetForTests } from '@web/data/yjs/manager';
import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

// Keyed on the DOCUMENT name, which is the whole point: the seat ceiling counts
// writable connections to one document, so a full canvas says nothing about the
// document Space beside it. A stub returning one flag for everything could not
// tell a correct component from one that reports the wrong Space's state.
//
// The stub hands over the RAW facts the server sends — what it granted, and
// which lifecycle state the socket is in — never a ready-made verdict. That is
// deliberate: the verdict is what this component computes, and a stub that
// computed it too would leave the real derivation untested (Gate 2 round 4
// found exactly that).
//
// It carries ALL FOUR values of `ConnectionStatus`, not just the two the happy
// path visits. Round 5 measured why: with only `connected` and `authFailed` in
// play, narrowing the guard to `status === 'connected'` — which kills the
// notice for the whole of every reconnect — left all eight tests green.
type Fake = {
  writeAccess: 'unknown' | 'granted' | 'denied';
  status: 'connecting' | 'connected' | 'authFailed' | 'disconnected';
};
const GRANTED: Fake = { writeAccess: 'granted', status: 'connected' };
const socketByDoc = new Map<string, Fake>();

vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: ({ name }: { name: string }) => {
    const fake = socketByDoc.get(name) ?? GRANTED;
    return {
      provider: null,
      synced: fake.status === 'connected',
      hasEverSynced: true,
      status: fake.status,
      writeAccess: fake.writeAccess,
      authFailedReason: fake.status === 'authFailed' ? 'Forbidden' : null,
    };
  },
}));

/**
 * The notice inside its tab's connection, the way `OpenSpace` puts it there: a
 * Space type with a document gets that document's connection, and one without
 * gets none.
 * @param root0 - The Space and who is looking.
 * @param root0.projectId - Project the Space belongs to.
 * @param root0.spaceId - The Space.
 * @param root0.type - Space type, which decides the document.
 * @param root0.readOnly - True when this person's role is view-only.
 * @returns The notice in its connection.
 */
function Notice({
  projectId,
  spaceId,
  type,
  readOnly,
}: {
  projectId: string;
  spaceId: string;
  type: SpaceType;
  readOnly?: boolean;
}): React.JSX.Element {
  const build = DOC_NAME_BUILDERS[type];
  const notice = <SpaceReadOnlyNotice readOnly={readOnly} spaceType={type} />;
  return build ? (
    <SpaceConnection name={build(projectId, spaceId)}>{notice}</SpaceConnection>
  ) : (
    notice
  );
}

/** The server denied writes to this document and the socket is healthy. */
function degrade(name: string): void {
  socketByDoc.set(name, { writeAccess: 'denied', status: 'connected' });
}

describe('SpaceReadOnlyNotice', () => {
  beforeEach(() => {
    socketByDoc.clear();
    _resetForTests();
  });

  it('says so when the server degraded this connection to read-only', () => {
    degrade('project-p1/canvas-s1');
    render(<Notice projectId='p1' spaceId='s1' type='canvas' />);
    const notice = screen.getByTestId('space-read-only-notice');
    expect(notice).toBeInTheDocument();
    // Announced without stealing focus: this arrives while the user is working,
    // and an alert would interrupt whatever they are doing to say "wait".
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveAttribute('aria-live', 'polite');
  });

  it('V1-10 an opaque base that takes the pointer, the warning tone on the surface inside, no blur', () => {
    degrade('project-p1/canvas-s1');
    render(<Notice projectId='p1' spaceId='s1' type='canvas' />);
    const notice = screen.getByTestId('space-read-only-notice');
    expect(notice).toHaveClass('bg-background', 'pointer-events-auto');
    const surface = notice.firstElementChild as HTMLElement;
    expect(surface).toHaveClass('bg-status-warning-bg', 'border-status-warning-border', 'text-status-warning-foreground');
    expect(notice).not.toHaveClass('backdrop-blur-sm');
    expect(surface).not.toHaveClass('backdrop-blur-sm');
  });

  it('V1-11 the sentence wraps, and the reconnect control sits after it inside the surface', () => {
    degrade('project-p1/canvas-s1');
    render(<Notice projectId='p1' spaceId='s1' type='canvas' />);
    const notice = screen.getByTestId('space-read-only-notice');
    const surface = notice.firstElementChild as HTMLElement;
    const button = screen.getByTestId('space-read-only-notice-reconnect');
    const sentence = [...surface.children].find((el) => el.tagName.toLowerCase() === 'span') as HTMLElement;
    expect(sentence).toHaveClass('text-balance');
    expect(sentence).not.toHaveClass('truncate');
    expect(button.parentElement).toBe(surface);
    expect(sentence.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says nothing in a Motion Space, whose annotations still save and whose runs go through the server (inner#2291)', () => {
    degrade('project-p1/web_animation-s1');
    render(<Notice projectId='p1' spaceId='s1' type='web_animation' />);
    expect(screen.queryByTestId('space-read-only-notice')).not.toBeInTheDocument();
  });

  it.each(LOCALE_CATALOGS)('has no Motion read-only sentence in %s', (_tag, catalog) => {
    expect(readPath(catalog, 'spaces.webAnimation.readOnlyNotice')).toBeUndefined();
  });

  it.each(LOCALE_CATALOGS)('has a sentence of its own for a Space with annotations in %s', (_tag, catalog) => {
    const sentence = readPath(catalog, 'spaces.annotatedReadOnlyNotice');
    expect(typeof sentence).toBe('string');
    expect(String(sentence).trim()).not.toBe('');
    expect(sentence).not.toBe(readPath(catalog, 'spaces.readOnlyNotice'));
  });

  it('stays out of the way while this connection may write', () => {
    render(<Notice projectId='p1' spaceId='s1' type='canvas' />);
    expect(
      screen.queryByTestId('space-read-only-notice'),
    ).not.toBeInTheDocument();
  });

  it('says nothing to a viewer — being read-only is their role, not a degrade', () => {
    // The server sends one flag for three different causes: this document is
    // meta, this member is a viewer, or the document is at its ceiling
    // (collab hooks/auth.ts). A viewer is read-only everywhere, always, and
    // telling them their editing was taken away describes something that never
    // happened. The role is the caller's to supply — the connection does not
    // carry it.
    degrade('project-p1/canvas-s1');
    render(
      <Notice projectId='p1' spaceId='s1' type='canvas' readOnly />,
    );
    expect(
      screen.queryByTestId('space-read-only-notice'),
    ).not.toBeInTheDocument();
  });

  it('keeps saying so while the socket is away reconnecting', () => {
    // `useSocket` deliberately does NOT clear `writeAccess` when the socket
    // closes (see its `onClose`), so a degraded document sits at denied +
    // disconnected for the whole reconnect window. Nothing about this person's
    // situation changed while the socket was away — they still cannot write,
    // and they still hold no seat (a degraded connection never took one) — so
    // neither should the notice.
    //
    // This case is why the guard is `status !== 'authFailed'` and not
    // `status === 'connected'`. Round 5 measured that swap: with no test
    // visiting this state, it killed the notice on every reconnect and left
    // the whole suite green.
    socketByDoc.set('project-p1/canvas-s1', {
      writeAccess: 'denied',
      status: 'disconnected',
    });
    render(<Notice projectId='p1' spaceId='s1' type='canvas' />);
    expect(screen.getByTestId('space-read-only-notice')).toBeInTheDocument();
  });

  it('stays quiet before the answer even if the socket drops first', () => {
    // The other half of the pre-handshake window, and it is not a frame long:
    // `onClose` sets `disconnected` without touching `writeAccess`, so a
    // connection that never got an answer sits at unknown + disconnected for
    // the whole outage. Round 5 covered `connecting` and stopped there — which
    // is the same shape of gap round 5 was itself fixing, one axis further in.
    socketByDoc.set('project-p1/canvas-s1', {
      writeAccess: 'unknown',
      status: 'disconnected',
    });
    render(<Notice projectId='p1' spaceId='s1' type='canvas' />);
    expect(
      screen.queryByTestId('space-read-only-notice'),
    ).not.toBeInTheDocument();
  });

  it('waits for the server to answer before claiming anything', () => {
    // Every connection starts here: `writeAccess: 'unknown'` means the
    // handshake has not come back yet, which is not the same as being denied.
    // Treating "not granted" as "denied" would flash the capsule at the top of
    // every Space on every page load, and the two look identical until the
    // answer lands.
    socketByDoc.set('project-p1/canvas-s1', {
      writeAccess: 'unknown',
      status: 'connecting',
    });
    render(<Notice projectId='p1' spaceId='s1' type='canvas' />);
    expect(
      screen.queryByTestId('space-read-only-notice'),
    ).not.toBeInTheDocument();
  });

  it('says nothing when the server REFUSED the document', () => {
    // Deleted Space, revoked membership, expired session. Writes are denied
    // here too, but "wait for a seat, or reconnect" is advice this person
    // cannot act on — each Space says that one its own way.
    socketByDoc.set('project-p1/canvas-s1', {
      writeAccess: 'denied',
      status: 'authFailed',
    });
    render(<Notice projectId='p1' spaceId='s1' type='canvas' />);
    expect(
      screen.queryByTestId('space-read-only-notice'),
    ).not.toBeInTheDocument();
  });

  it('reports per document — a full canvas is silent in the document Space', () => {
    // Same Space id, different kinds. The doc name carries the kind, so these
    // are two separate documents with two separate ceilings.
    degrade('project-p1/canvas-s1');
    const { unmount } = render(
      <Notice projectId='p1' spaceId='s1' type='canvas' />,
    );
    expect(screen.getByTestId('space-read-only-notice')).toBeInTheDocument();
    unmount();

    render(<Notice projectId='p1' spaceId='s1' type='document' />);
    expect(
      screen.queryByTestId('space-read-only-notice'),
    ).not.toBeInTheDocument();
  });

  it('uses the Timeline content connection for a degraded Timeline editor', () => {
    degrade('project-p1/timeline-s1');
    render(<Notice projectId='p1' spaceId='s1' type='timeline' />);
    expect(DOC_NAME_BUILDERS.timeline?.('p1', 's1')).toBe('project-p1/timeline-s1');
    expect(screen.getByTestId('space-read-only-notice')).toBeInTheDocument();
  });

  it('renders a healthy Timeline connection without a degrade notice', () => {
    expect(() =>
      render(
        <Notice projectId='p1' spaceId='s1' type='timeline' />,
      ),
    ).not.toThrow();
    expect(
      screen.queryByTestId('space-read-only-notice'),
    ).not.toBeInTheDocument();
  });

  // Reconnecting is the ONLY way out: the connection's read-only flag is fixed
  // for its whole life (collab sets it once, at the handshake) and nothing
  // tells a connected client that a seat has come free.
  it('reconnects when the control is pressed', async () => {
    // Asserts the button DOES something, not that it exists. Round 6 measured
    // the difference: replacing its handler with an empty function left the
    // whole suite green, and a capsule whose only way out is inert is worse
    // than no capsule — it tells the user to do something that does nothing.
    const reload = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...original, reload },
    });
    try {
      degrade('project-p1/document-s2');
      render(
        <Notice projectId='p1' spaceId='s2' type='document' />,
      );
      const button = screen.getByTestId('space-read-only-notice-reconnect');
      expect(button).toBeInstanceOf(HTMLButtonElement);
      await userEvent.click(button);
      expect(reload).toHaveBeenCalledOnce();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: original,
      });
    }
  });

  it.each<[SpaceType, string]>([
    // Annotations still save in these two at the seat limit (inner#2291).
    ['canvas', 'spaces.annotatedReadOnlyNotice'],
    ['document', 'spaces.annotatedReadOnlyNotice'],
    ['3d', 'spaces.readOnlyNotice'],
    ['timeline', 'spaces.readOnlyNotice'],
  ])('shows a %s Space the words of %s, in every locale we ship', (type, key) => {
    // Asserts what the component PUTS ON SCREEN against each catalog, not that
    // two named keys exist. The difference is measurable: round 5 pointed the
    // component at `spaces.document.loading` — so the capsule read "Loading
    // editor…" — and the key-existence version of this test stayed green in all
    // five languages. Reading the expected text out of the catalog rather than
    // hard-coding it keeps this from becoming a second place to edit the copy.
    try {
      for (const [tag, catalog] of LOCALE_CATALOGS) {
        setLocale(tag);
        degrade(DOC_NAME_BUILDERS[type]!('p1', 'locale'));
        const { unmount } = render(
          <Notice
            projectId='p1'
            spaceId='locale'
            type={type}
          />,
        );
        const notice = screen.getByTestId('space-read-only-notice');
        expect(
          notice.textContent,
          `${tag}: the notice's sentence`,
        ).toBe(`${readPath(catalog, key)}${readPath(catalog, 'spaces.readOnlyReconnect')}`);
        expect(
          screen.getByTestId('space-read-only-notice-reconnect').textContent,
          `${tag}: the reconnect button`,
        ).toBe(readPath(catalog, 'spaces.readOnlyReconnect'));
        unmount();
        socketByDoc.clear();
      }
    } finally {
      // Back to what `vitest.setup.ts` selects, so the next file is unaffected.
      setLocale('en');
    }
  });
});
