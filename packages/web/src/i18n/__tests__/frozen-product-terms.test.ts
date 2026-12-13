// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resetLocales, setLocale, setLocaleMessages, t } from '@breatic/shared';

import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

// Frozen product terms (#1336): a fixed set of product vocabulary that must
// render as the SAME English string in every locale — roles as Title Case
// (Owner / Editor / Viewer / Admin / Maintainer / Guest), entity + space-type
// nouns as Title Case (Studio / Project / Space / Canvas / Document /
// Timeline). These are deliberate brand-vocabulary terms, never localized.
//
// The catalog is duplicated across several key namespaces (role.* /
// badge.role* / recent.role.* / members.role* / share.role.*); freezing every
// copy to the same English value also removes the pre-existing zh-CN drift
// (e.g. role.editor='编辑' vs badge.roleEditor='编辑者').

/** Each frozen i18n key paired with its required English value (all locales). */
const FROZEN_TERMS: ReadonlyArray<readonly [string, string]> = [
  // Project roles — Title Case English.
  ['role.owner', 'Owner'],
  ['role.editor', 'Editor'],
  ['role.commenter', 'Commenter'],
  ['role.viewer', 'Viewer'],
  // Studio container badge (project cards).
  ['studio.container.badge.roleOwner', 'Owner'],
  ['studio.container.badge.roleEditor', 'Editor'],
  ['studio.container.badge.roleCommenter', 'Commenter'],
  ['studio.container.badge.roleViewer', 'Viewer'],
  // Recent landing card badge.
  ['studio.recent.role.owner', 'Owner'],
  ['studio.recent.role.editor', 'Editor'],
  ['studio.recent.role.commenter', 'Commenter'],
  ['studio.recent.role.viewer', 'Viewer'],
  // Studio member roles.
  ['studio.container.members.roleAdmin', 'Admin'],
  ['studio.container.members.roleMaintainer', 'Maintainer'],
  ['studio.container.members.roleGuest', 'Guest'],
  // Project-invite role labels (key name is edit/comment/view, semantics editor/commenter/viewer).
  ['share.role.edit', 'Editor'],
  ['share.role.comment', 'Commenter'],
  ['share.role.view', 'Viewer'],
  // Entity + space-type nouns — Title Case English.
  ['studio.container.tabs.projects', 'Projects'],
  ['studio.container.dialog.studioLabel', 'Studio'],
  ['spaces.kind.canvas', 'Canvas'],
  ['spaces.kind.document', 'Document'],
  ['spaces.kind.timeline', 'Timeline'],
  // Slug (2026-07-29). The blanket guard bans the four old translated forms;
  // these pin the label keys themselves, so a NEW translation of the word
  // (one nobody has thought of yet) still fails here.
  ['studio.container.settings.slug', 'Slug'],
  ['studio.container.dialog.slugLabel', 'Slug'],
  ['auth.onboarding.slugLabel', 'Slug'],
];

/**
 * Dead keys removed, asserted absent so re-adding one is a failing test.
 *
 * Rows leaving the freeze lists above have to land here, or the guarantee
 * quietly disappears with them: the blanket denylist deliberately cannot cover
 * these collision-prone nouns (see the comment on COLLISION_FROZEN), so if such
 * a key comes back with a translated noun and a real reader, the dead-key check
 * is satisfied, the collision guard is gone, and nothing fails.
 *
 * Reviving a key means deleting its row here first. Nothing else announces
 * that: put the key back in the catalogs and five tests fail, one per locale,
 * naming a file the person editing locales was not looking at. That is the
 * intended friction — a key comes back only on purpose — but it is friction
 * nobody warns you about, so it is written down in both places that could
 * send you here: this docstring and the dead-key check's finding message.
 *
 * First batch removed as part of #1336 (decision A); the rest on 2026-08-01,
 * when the dead-key check stopped counting a test fixture as a reader; the
 * four `notifications.*` ones on 2026-08-05, when the bell stopped settling
 * decisions and its role hints and per-kind request lines lost their reader.
 */
const REMOVED_DEAD_KEYS: readonly string[] = [
  // The conversation history sheet and the header's history and new buttons,
  // replaced by the Agent icon rail (inner#2250), with the relative times only
  // the sheet's rows showed.
  'chat.history.title',
  'chat.history.description',
  'chat.history.empty',
  'chat.history.loading',
  'chat.history.loadingMore',
  'chat.conversation.untitled',
  'chat.conversation.rename',
  'chat.conversation.delete',
  'chat.conversation.renamePlaceholder',
  'chat.conversation.deleteTitle',
  'chat.conversation.rowActions',
  'chrome.tooltip.openHistory',
  'chrome.tooltip.newConversation',
  'chat.relative.yesterday',
  'chat.relative.weeksAgo',
  'chat.relative.monthsAgo',
  // Finishing an upload answers 202 and its ending reaches the page through
  // the upload status query, which names the reason (inner#1367).
  'server.error.upload_empty',
  // A comment is written in a card in the panel, where Save and Cancel are
  // the pair every write box carries. The floating box that used to hold a
  // Post button, and the notice it dismissed, are gone with it.
  'spaces.document.comment.post',
  'spaces.document.comment.dismissNotice',
  // No model the catalog carries has a vocal-free switch any more (#2156).
  'canvas.generatePanel.musicInstrumentalOnly',
  'canvas.generatePanel.musicWithVocals',
  // inner#2142 design 17: the extraction rule, the rail's hover hints, the
  // shot list command and the whole-document menu are gone; saving a
  // snapshot moved to the snapshot panel's own keys.
  'spaces.document.extract.rule',
  'spaces.document.extract.ruleText',
  'spaces.document.extract.skipped',
  'spaces.document.extract.skippedItem',
  'spaces.document.rail.extractHint',
  'spaces.document.rail.stylesHint',
  'spaces.document.commands.ai_storyboard',
  'spaces.document.docMenu.label',
  'spaces.document.docMenu.restoreSnapshot',
  'spaces.document.docMenu.comments',
  'spaces.document.docMenu.commentsUnresolved',
  'spaces.document.docMenu.commentsNone',
  'spaces.document.docMenu.saveSnapshot',
  // Google now renders and localizes its official button; the placeholder is gone.
  'auth.login.continueWithGoogle',
  'auth.login.googleSoon',
  // Voices come from the catalog alone since #2156: the two errors of the
  // vendor voice lookups went with the lookups.
  'server.canvas.voices_provider_unconfigured',
  'server.canvas.voices_upstream_failed',
  // A node carries several tasks at once (#186), so nothing refuses a second
  // one and nothing aborts a task over a stream that would not take an event:
  // the lock that answered "busy", the error naming its holder, and the 503
  // the handling-open publish raised are all gone.
  'canvas.generatePanel.errorBusy',
  'server.canvas.node_locked',
  'server.canvas.stream_unavailable',
  // The task panel's own static title. It is filtered to one state and names
  // that state in its heading instead, so a generic "Tasks" has no place to go
  // (user 2026-09-06).
  'canvas.task.panelTitle',
  // The panel's static price line and its placeholder upgrade button, both
  // replaced in #106: prices now come from the subscription config through
  // `TierOffer`, and each tier has its own button in the comparison table.
  // The badge on the account menu's credits entry, which said the feature was
  // not open yet. It opens the credits overlay now (#12).
  'studio.topBar.notOpenYet',
  'membership.pricePerMonth',
  'membership.upgrade',
  // The comparison table's monthly-fee row, gone in #253: a tier has a price
  // per period now, and the cards carry both. A single row headed "Monthly"
  // could only show one of them.
  'membership.monthlyFee',
  // The yearly card's small line said what a year worked out at per month and
  // that it saved two months. It states the saving as a percentage now, which
  // is how the products this one sits beside write it.
  'membership.perMonthEquivalent',
  'chat.conversation.startNew',
  'notifications.roleHint.editor',
  'notifications.roleHint.viewer',
  'notifications.request.audio',
  'notifications.request.project',
  'studio.container.projects.title',
  'spaces.tab.kind_canvas',
  'spaces.tab.kind_document',
  'spaces.tab.kind_timeline',
  'spaces.tab.new',
  'spaces.tab.drawer',
  'spaces.drawer.new_canvas',
  'spaces.drawer.new_document',
  'spaces.drawer.new_timeline',
  // Collections left the product (inner#1959): its tab, cards, create
  // entries, visibility badge, toolbar placeholders and recent section went
  // with it, and the Recent landing lists projects alone, so its per-section
  // empty line can no longer show.
  'studio.container.collections',
  'studio.container.tabs.collections',
  'studio.container.dialog.newCollectionTitle',
  'studio.container.dialog.slugHelperCollection',
  'studio.container.dialog.namePlaceholderCollection',
  'studio.container.dialog.slugPlaceholderCollection',
  'studio.container.badge.visibilityPrivate',
  'studio.container.badge.visibilityStudio',
  'studio.container.toolbar.sortValue',
  'studio.container.card.assetCount',
  'spaces.create.notAvailable',
  'studio.rail.createCollection',
  'studio.rail.comingSoon',
  'studio.recent.collectionsTitle',
  'studio.recent.emptyCollections',
  'studio.recent.emptyProjects',
  'studio.container.members.cannotInvitePersonal',
  'members.stack.removeAria',
  'project.toolbar.uploadFile',
  'message.addedToTimeline',
  'server.email.welcome_subject',
  'editor.accept',
  // View opens a Space as a tab, as pressing its drawer row does (inner#1528);
  // the read-only panel these were shown in is gone.
  'spaces.readonly.canvas.title',
  'spaces.readonly.document.title',
  'spaces.readonly.timeline.title',
  'spaces.readonly.timeline.description',
  // The 3D generation dialog replaced its placeholder, whose disabled prompt
  // and reference picker read these (inner#1691).
  'spaces.threeD.generationDev',
  'spaces.threeD.prompt',
  'spaces.threeD.reference',
  'spaces.threeD.chooseReference',
];

describe('frozen product terms (#1336)', () => {
  beforeEach(() => {
    resetLocales();
    for (const [locale, catalog] of LOCALE_CATALOGS) {
      setLocaleMessages(locale, catalog);
    }
    setLocale('en');
  });

  afterEach(() => {
    setLocale('en');
  });

  describe('render as fixed English Title Case in every locale', () => {
    for (const [locale] of LOCALE_CATALOGS) {
      for (const [key, value] of FROZEN_TERMS) {
        it(`${locale}: ${key} → "${value}"`, () => {
          setLocale(locale);
          expect(t(key)).toBe(value);
        });
      }
    }
  });

  describe('sentences that named Collection no longer do (inner#1959)', () => {
    for (const [locale, catalog] of LOCALE_CATALOGS) {
      for (const key of ['studio.recent.subtitle', 'studio.container.settings.dangerHint']) {
        it(`${locale}: ${key}`, () => {
          expect(String(readPath(catalog, key))).not.toMatch(/collection/i);
        });
      }
    }
  });

  describe('dead keys removed from every locale', () => {
    for (const [locale, catalog] of LOCALE_CATALOGS) {
      for (const key of REMOVED_DEAD_KEYS) {
        it(`${locale}: ${key} absent`, () => {
          expect(readPath(catalog, key)).toBeUndefined();
        });
      }
    }
  });

  /**
   * Collision-noun keys (#1340): Canvas / Document / Timeline / Space have a
   * translated form that collides with a genuine common word that legitimately
   * stays localized (画布 = drawing surface, 文件/文档 = a file, 時間軸/タイムライン
   * = the video-editor track, スペース/스페이스 = a Workspace substring), so they
   * cannot go in the blanket no-translated-product-noun denylist. They are
   * frozen per-key here instead: each key must CONTAIN the English term inside
   * its (still-translated) sentence and NOT contain any of the localized noun
   * forms. Today only sentences naming a Space carry a row; Canvas, Document
   * and Timeline are frozen as whole values by FROZEN_TERMS (`spaces.kind.*`),
   * and a new sentence key that names one of them needs a row here with its
   * forms. The blanket forms (Project / Work / Studio / Space's
   * 工作面·作業面) are owned by the lint guard.
   */
  const SPACE_FORMS = ['工作面', '作業面', 'スペース', '스페이스', '작업면'];

  /**
   * The Traditional Chinese form of Document is the Simplified word for
   * "file", so the lint guard cannot ban it; the Document keys are pinned here.
   */
  const DOCUMENT_FORMS = ['文档', '文件', 'ドキュメント', '문서'];

  /** Motion, the web animation Space type (#1490), translated as a common word. */
  const MOTION_FORMS = ['动效', '动画', '動畫', '動效', 'モーション', '모션'];

  /** Each collision key paired with its English term + the localized forms that must be absent. */
  const COLLISION_FROZEN: ReadonlyArray<
    readonly [key: string, term: string, forbidden: readonly string[]]
  > = [
    ['chrome.tooltip.newSpace', 'Space', SPACE_FORMS],
    ['chrome.tooltip.allSpaces', 'Space', SPACE_FORMS],
    ['project.space.noActive', 'Space', SPACE_FORMS],
    ['spaces.create.title', 'Space', SPACE_FORMS],
    ['spaces.document.unavailable.text', 'Document', DOCUMENT_FORMS],
    ['spaces.document.refusedNotice', 'Document', DOCUMENT_FORMS],
    ['spaces.document.comment.empty', 'Document', DOCUMENT_FORMS],
    ['spaces.document.schemaOutdated.headline', 'Document', DOCUMENT_FORMS],
    ['spaces.document.extract.noOtherDocument', 'Document', DOCUMENT_FORMS],
    ['membership.quota.concurrentEditors', 'Document', DOCUMENT_FORMS],
    ['membership.card.connections', 'Document', DOCUMENT_FORMS],
    ['spaces.kind.webAnimation', 'Motion', MOTION_FORMS],
    ['timeline.webAnimation.goMake', 'Motion', MOTION_FORMS],
    ['timeline.webAnimation.openInMotion', 'Motion', MOTION_FORMS],
  ];

  // The freeze applies to the four non-English locales; en is the source and
  // keeps its own casual lowercase common words ("New canvas", "personal
  // studio"), so the collision + lowercase-studio assertions skip it.
  const NON_EN_CATALOGS = LOCALE_CATALOGS.filter(([locale]) => locale !== 'en');

  describe('collision-noun keys frozen per-key in every non-English locale', () => {
    for (const [locale] of NON_EN_CATALOGS) {
      for (const [key, term, forbidden] of COLLISION_FROZEN) {
        it(`${locale}: ${key} keeps "${term}" English`, () => {
          setLocale(locale);
          const value = t(key);
          expect(value).toContain(term);
          for (const form of forbidden) expect(value).not.toContain(form);
        });
      }
    }
  });

  /**
   * Role-name collision keys (#1337 sentence freeze): most role-name
   * translations are collision-free and owned by the blanket
   * no-translated-product-noun denylist (所有者 / 编辑者 / 管理员 / …). A
   * few translated role forms collide with a legitimate word, so they cannot
   * go in the blanket guard and are frozen per-key here instead:
   *   - Editor: the Editor *tool* feature stays エディター / 에디터, so only the
   *     role-only kanji/hangul (編集者 / 편집자) is denied; the role uses in
   *     these keys must not reintroduce the tool's katakana/hangul form.
   *   - Viewer: ko 뷰어 also names the read-only viewer plugin.
   * `t(key)` with no args returns the raw ICU message, so the select-branch
   * literals (editor {Editor} …) are asserted directly on the raw string.
   */
  const EDITOR_COLLISION = ['エディタ', 'エディター', '에디터'];
  const VIEWER_COLLISION = ['뷰어'];
  // `decision.body`'s `other {a member}` fallback is the PROJECT member role
  // (unrelated to the studio creator/member → maintainer/guest rename); its
  // 成员 / メンバー / 멤버 forms double as the generic "member count" word, so this
  // one stays a per-key freeze here.
  const MEMBER_COLLISION = ['成员', '成員', 'メンバー', '멤버'];

  /** Each role-collision key paired with its English term + the localized forms that must be absent. */
  const ROLE_COLLISION_FROZEN: ReadonlyArray<
    readonly [key: string, term: string, forbidden: readonly string[]]
  > = [
    // Bell "invited as …" subtitles.
    ['notifications.subtitle.invitedAsEditor', 'Editor', EDITOR_COLLISION],
    ['notifications.subtitle.invitedAsCommenter', 'Commenter', []],
    ['notifications.subtitle.invitedAsViewer', 'Viewer', VIEWER_COLLISION],
    // The decision landing page's one ICU body carries the role vocabulary for
    // all five flows now, so the freeze that guarded the two deleted invite
    // pages moves onto it (raw message asserts the frozen branch literal).
    ['decision.body', 'Editor', EDITOR_COLLISION],
    ['decision.body', 'Viewer', VIEWER_COLLISION],
    ['decision.body', 'Member', MEMBER_COLLISION],
  ];

  describe('role-collision keys frozen per-key in every non-English locale', () => {
    for (const [locale] of NON_EN_CATALOGS) {
      for (const [key, term, forbidden] of ROLE_COLLISION_FROZEN) {
        it(`${locale}: ${key} keeps "${term}" English`, () => {
          setLocale(locale);
          const value = t(key);
          expect(value).toContain(term);
          for (const form of forbidden) expect(value).not.toContain(form);
        });
      }
    }
  });

  /**
   * The bell's "Joined as …" subtitle names the role as the product noun in English too, as its Maintainer and Guest
   * siblings already do (inner#2291 A10): never the lowercase word.
   */
  const EN_ROLE_SUBTITLES: ReadonlyArray<readonly [key: string, value: string]> = [
    ['notifications.subtitle.invitedAsMaintainer', 'Joined as a Maintainer'],
    ['notifications.subtitle.invitedAsGuest', 'Joined as a Guest'],
    ['notifications.subtitle.invitedAsEditor', 'Joined as an Editor'],
    ['notifications.subtitle.invitedAsCommenter', 'Joined as a Commenter'],
    ['notifications.subtitle.invitedAsViewer', 'Joined as a Viewer'],
  ];

  describe('English role subtitles name the role as the product noun', () => {
    for (const [key, value] of EN_ROLE_SUBTITLES) {
      it(`en: ${key} → "${value}"`, () => {
        setLocale('en');
        expect(t(key)).toBe(value);
        expect(t(key)).not.toMatch(/\b(editor|commenter|viewer|maintainer|guest)\b/);
      });
    }
  });

  /**
   * The left menu's disabled comment tool names the role a Viewer lacks, Commenter (inner#2291 R4-4). It is the
   * same sentence as `menu.disabledTooltip` with the role swapped, so Commenter stays English wherever Editor does.
   */
  describe('the disabled comment tool tooltip names Commenter as the product noun in every locale', () => {
    for (const [locale, catalog] of LOCALE_CATALOGS) {
      it(`${locale}: menu.commentDisabledTooltip is menu.disabledTooltip with Commenter for Editor`, () => {
        const editorLine = readPath(catalog, 'menu.disabledTooltip') as string;
        expect(editorLine).toContain('Editor');
        expect(readPath(catalog, 'menu.commentDisabledTooltip')).toBe(editorLine.replace('Editor', 'Commenter'));
      });
    }
  });

  /**
   * Every English reference to a project role is the frozen product noun, capitalised: Owner, Editor, Commenter,
   * Viewer (inner#2291 R3-3), as `decision.body` ("as an Editor"), `server.mail.role_upgrade.lead` ("become Editor")
   * and the bell's `invitedAs*` subtitles write it. The guard reads only the text a user sees: ICU select and plural
   * branch labels (`owner {Owner}`) and placeholders (`{role}`) are not words on screen.
   */
  const LOWERCASE_ROLE = /\b(?:owners?|editors?|commenters?|viewers?)\b/;

  /**
   * English keys whose lowercase word is not a project role. Each entry says what the word means there; a key whose
   * word does name a role belongs in the fix, not here.
   */
  const NON_ROLE_USES: ReadonlyMap<string, string> = new Map([
    // The document Space's text editor (the editing surface) is loading, not the Editor role.
    ['spaces.document.loading', 'the text editor component'],
    // The document Space's editor software was updated; asks for a reload, names no role.
    ['spaces.document.schemaOutdated.headline', 'the text editor component'],
    // A generation template's prompt sent to the video model: the live stream's audience.
    ['canvas.template.livestream-pitch.prompt', 'the audience of a live stream in a video prompt'],
    // A generation template's script: the audience of the episode being written.
    ['canvas.template.comic-drama-episode.node.script.text', 'the audience of a video episode in a script'],
  ]);

  /**
   * The index of the brace that closes the one at `open`.
   * @param message - The ICU message.
   * @param open - The index of an opening brace.
   * @returns The index of its closing brace, or the message length when it has none.
   */
  function closingBrace(message: string, open: number): number {
    let depth = 0;
    for (let i = open; i < message.length; i += 1) {
      if (message[i] === '{') depth += 1;
      else if (message[i] === '}') {
        depth -= 1;
        if (depth === 0) return i;
      }
    }
    return message.length;
  }

  /**
   * The text of an ICU message a user can see: literal text and every select or plural branch's text, without
   * placeholders or branch labels. A brace group that is not an ICU argument (a template's `{✏️ …}` hint) is shown
   * as written, so its words count.
   * @param message - The ICU message.
   * @returns Its visible text, pieces separated by spaces.
   */
  function visibleText(message: string): string {
    let out = '';
    let i = 0;
    while (i < message.length) {
      if (message[i] !== '{') {
        out += message[i];
        i += 1;
        continue;
      }
      const end = closingBrace(message, i);
      const inner = message.slice(i + 1, end);
      i = end + 1;
      const argument = /^\s*\w+\s*(?:,\s*(\w+)\s*(?:,([\s\S]*))?)?$/.exec(inner);
      if (argument === null) {
        out += ` ${visibleText(inner)} `;
        continue;
      }
      const [, kind, branches] = argument;
      if (kind !== 'select' && kind !== 'plural' && kind !== 'selectordinal') {
        out += ' ';
        continue;
      }
      let rest = branches ?? '';
      // Each branch: an optional `offset:n`, a label (`editor`, `=0`, `other`), then its message in braces.
      while (rest.trim() !== '') {
        const open = rest.indexOf('{');
        if (open === -1) break;
        const close = closingBrace(rest, open);
        out += ` ${visibleText(rest.slice(open + 1, close))} `;
        rest = rest.slice(close + 1);
      }
    }
    return out;
  }

  /**
   * Every string in a catalog with its dotted key.
   * @param node - A catalog or part of one.
   * @param path - The key so far.
   * @returns The strings.
   */
  function strings(node: unknown, path = ''): Array<readonly [string, string]> {
    if (typeof node === 'string') return [[path, node]];
    if (node === null || typeof node !== 'object') return [];
    return Object.entries(node).flatMap(([key, value]) => strings(value, path === '' ? key : `${path}.${key}`));
  }

  describe('English names a project role only as the capitalised product noun', () => {
    const en = strings(LOCALE_CATALOGS[0][1]);

    it('reads the visible text of an ICU message, without branch labels or placeholders', () => {
      expect(visibleText('{role, select, editor {Editor} owner {Owner} other {{role}}} on {project}'))
        .not.toMatch(LOWERCASE_ROLE);
      expect(visibleText('{n, plural, one {# viewer} other {# viewers}}')).toMatch(LOWERCASE_ROLE);
      expect(visibleText('Ask the owner {name}')).toMatch(LOWERCASE_ROLE);
    });

    it('no English string outside the non-role list carries a lowercase role word', () => {
      const offenders = en
        .filter(([key, value]) => !NON_ROLE_USES.has(key) && LOWERCASE_ROLE.test(visibleText(value)))
        .map(([key, value]) => `${key}: ${value}`);
      expect(offenders).toEqual([]);
    });

    it('every non-role entry is still an English key using the word, so the list never goes stale', () => {
      const byKey = new Map(en);
      for (const key of NON_ROLE_USES.keys()) {
        expect(visibleText(byKey.get(key) ?? ''), key).toMatch(LOWERCASE_ROLE);
      }
    });
  });

  /**
   * Maintainer / Guest (the renamed studio roles, #1374) keep their English
   * label inside still-translated sentences. Unlike Creator/Member's
   * クリエイター / 成员, their localized forms (维护者 / 访客 / ゲスト / …) are NOT
   * genuine common words used elsewhere in the product, so there is nothing to
   * exclude — a plain "contains the English term" freeze is enough.
   */
  const ROLE_SENTENCE_FROZEN: ReadonlyArray<readonly [key: string, term: string]> = [
    ['notifications.subtitle.invitedAsMaintainer', 'Maintainer'],
    ['studio.container.members.promoteToMaintainer', 'Maintainer'],
    ['decision.body', 'Maintainer'],
    ['notifications.subtitle.invitedAsGuest', 'Guest'],
    ['studio.container.members.demoteToGuest', 'Guest'],
    ['decision.body', 'Guest'],
  ];

  describe('renamed maintainer/guest role sentences keep English in every non-English locale', () => {
    for (const [locale] of NON_EN_CATALOGS) {
      for (const [key, term] of ROLE_SENTENCE_FROZEN) {
        it(`${locale}: ${key} keeps "${term}" English`, () => {
          setLocale(locale);
          expect(t(key)).toContain(term);
        });
      }
    }
  });

  /**
   * Lowercase-English "studio" that names the Studio entity (not the ICU
   * {studio} placeholder, not a /studio/ URL) is capitalized to the frozen
   * brand term. These server / dialog strings carried a bare lowercase
   * "studio"; after the freeze they must read "Studio". A fourth entry,
   * studio.container.members.cannotInvitePersonal, went with its key on
   * 2026-08-01 — nothing read it.
   */
  const LOWERCASE_STUDIO_KEYS: readonly string[] = [
    'server.studio.team_limit_reached',
    'server.studio.cannot_modify_personal',
    'studio.container.dialog.createStudioError',
  ];

  describe('lowercase studio entity capitalized to Studio in every non-English locale', () => {
    for (const [locale] of NON_EN_CATALOGS) {
      for (const key of LOWERCASE_STUDIO_KEYS) {
        it(`${locale}: ${key} reads "Studio" not lowercase "studio"`, () => {
          setLocale(locale);
          const value = t(key);
          expect(value).toContain('Studio');
          expect(value).not.toMatch(/\bstudio\b/);
        });
      }
    }
  });
});
