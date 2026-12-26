// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import {
  Bookmark,
  Captions,
  Copy,
  CopyPlus,
  Download,
  History,
  ImagePlus,
  Loader2,
  Lock,
  MessageCircle,
  MessageSquarePlus,
  Mic,
  Pencil,
  RectangleGoggles,
  Replace,
  ScanText,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  Undo2,
  Ungroup,
  Unlock,
  Upload,
  Wrench,
} from 'lucide-react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@web/components/ui/dropdown-menu';
import { useTranslation } from '@web/i18n/use-translation';
import type { MiniToolIcon } from '@breatic/shared/mini-tools';
import { formatShortcut } from '@web/spaces/canvas/format-shortcut';
import { CANVAS_KEY_SHORTCUTS } from '@web/spaces/canvas/shortcuts/canvas-shortcuts';
import { MINI_TOOL_ICONS } from '@web/spaces/canvas/mini-tool/tool-icons';

/**
 * The rows of a tools menu: each tool with its icon, and a separator wherever
 * the list turns between model tools and edits. The right-click Tools submenu
 * and the tools bar's More list both draw their rows with it.
 * @param props - Component props.
 * @param props.tools - The tools, in menu order.
 * @param props.onPick - Called with the picked tool's id.
 * @param props.testIdPrefix - Prefix of each row's test id, before the tool id.
 * @returns The rows.
 */
export function ToolMenuItems({
  tools,
  onPick,
  testIdPrefix,
}: {
  tools: readonly NodeMenuTool[];
  onPick: (toolId: string) => void;
  testIdPrefix: string;
}): React.JSX.Element {
  const t = useTranslation();
  return (
    <>
      {tools.map((tool, index) => {
        const Icon = MINI_TOOL_ICONS[tool.icon];
        return (
          <React.Fragment key={tool.id}>
            {index > 0 && tool.model !== tools[index - 1].model ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem data-testid={`${testIdPrefix}${tool.id}`} onSelect={() => onPick(tool.id)}>
              <Icon className='me-2 h-4 w-4' aria-hidden='true' />
              {t(tool.labelKey)}
            </DropdownMenuItem>
          </React.Fragment>
        );
      })}
    </>
  );
}

/** The two frames a video's menu takes, in menu order. */
const FRAMES = [{ frame: 'first', Icon: SkipBack }, { frame: 'last', Icon: SkipForward }] as const;

/** One row of the tools submenu. */
export interface NodeMenuTool {
  id: string;
  labelKey: string;
  icon: MiniToolIcon;
  /** Runs on a model and spends credits; a separator stands wherever the list turns between these and the edits. */
  model: boolean;
}

interface NodeContextMenuProps {
  /** Whether the menu is open (driven by the canvas's node right-click handler). */
  open: boolean;
  /** Viewport x of the right-click; the menu anchors here. */
  x: number;
  /** Viewport y of the right-click; the menu anchors here. */
  y: number;
  /** Current lock state of the right-clicked node — picks the lock / unlock label. */
  locked: boolean;
  /** Open-state change (Escape / outside click / selection closes it). */
  onOpenChange: (open: boolean) => void;
  /** Toggle the node's lock state. */
  onToggleLock: () => void;
  /** Whether the right-clicked target is a node or a group — picks the items + wording. */
  target?: 'node' | 'group';
  /** Enter inline rename for the node / group name. */
  onRename?: () => void;
  /** Delete the node / group (routed through the guarded delete path). */
  onDelete?: () => void;
  /**
   * Open the file picker to fill / replace this node's content (node target
   * only). Its presence also gates the Generate / Upload / Tools block — a
   * read-only viewer or commenter passes none, so the block hides.
   */
  onUpload?: () => void;
  /**
   * Start picking a node of the same kind on the canvas whose content replaces
   * this node's (inner#2329). Passed for node kinds that keep a history, the
   * one the old content comes back from; when absent the item does not render.
   */
  onReplace?: () => void;
  /** Open the record panel (audio nodes only, inner#1697); when absent the item does not render. */
  onRecord?: () => void;
  /**
   * Open the Generate panel for this node. Passed for content nodes of a
   * modality that generates (`canGenerate`); when absent the Generate item
   * does not render, so a text node never shows it. Which PANEL opens is
   * decided downstream by the modality, so this stays one handler however
   * many panels exist.
   */
  onGenerate?: () => void;
  /**
   * Reset this image node to a fresh blank image (image nodes only, #1623).
   * Passed only for `type === 'image'` non-read-only nodes; when absent the item
   * does not render, so it never appears on text / audio / video nodes.
   */
  onResetImage?: () => void;
  /**
   * Open the node-history panel for this node (#1619, browse + restore past
   * results). Passed for editable content nodes; when absent the item does
   * not render, so it never appears on a group or to a read-only user.
   */
  onOpenHistory?: () => void;
  /**
   * Whether this node has the item at all. Only a text node does: every other
   * modality's content is an asset that already has a row of its own, while
   * words are replaced by the next keystroke and nothing keeps them unless
   * the user says so.
   */
  snapshotOffered?: boolean;
  /**
   * Keep a copy of what this node says right now (#2175). Absent on an
   * offered item disables it rather than dropping it: a node saying nothing
   * has nothing to keep, and the user sees that where the item always is.
   */
  onSnapshot?: () => void;

  /**
   * Whether this node holds an asset at all, which is what Download and
   * Understand act on. A text node holds words and never an asset, so the two
   * are left out of its menu entirely: an item greyed on every text node
   * forever says "not right now" about something that is never going to be
   * offered (user 2026-09-20). Defaults to true, because every other content
   * kind shows one.
   *
   * Separate from the two handlers below, which answer the other question:
   * whether THIS node can act right now. A node offering an asset it has not
   * finished loading keeps both items, greyed.
   */
  assetActionsOffered?: boolean;
  /**
   * Download this node's content. Passed when the node is showing content on
   * screen; when absent the item is disabled, so a node whose content the
   * user cannot see says so rather than dropping the item off the menu.
   */
  onDownload?: () => void;
  /** Read what this node is showing into a text node downstream; absent disables the item rather than hiding it. */
  onUnderstand?: () => void;
  /** A press of Understand on this node is still waiting (inner#1490): the item shows it and takes no press. */
  understanding?: boolean;
  /** Open the Motion result this video was exported from (#1490); absent leaves the item out. */
  onOpenSourceAnimation?: () => void;
  /**
   * Whether this node's kind can carry speech (audio and video, inner#856).
   * Other kinds leave Transcribe out; a node of such a kind holding nothing
   * yet keeps it, greyed.
   */
  transcribeOffered?: boolean;
  /** Open the transcribe panel; absent disables the item rather than hiding it. */
  onTranscribe?: () => void;
  /** Whether this node is a video, whose first and last frame can be taken (inner#1697). */
  framesOffered?: boolean;
  /** Whether the video is still being made ready for that: both items are greyed, and a press goes to `onFrame`, which says so. */
  framesPending?: boolean;
  /** Take one of the two frames into a new image node; absent greys both items: the node holds no video. */
  onFrame?: (frame: 'first' | 'last') => void;
  /**
   * Whether this node's kind has mini-tools at all (inner#888 §7.1). A kind
   * with none leaves the Tools row out.
   */
  toolsOffered?: boolean;
  /**
   * The tools this node can run now, in menu order. Absent or empty greys
   * the row: the node holds nothing for a tool to work on yet.
   */
  tools?: readonly NodeMenuTool[];
  /** Open the chosen tool's panel. */
  onTool?: (toolId: string) => void;
  /** Copy the node / group (with its members) to the clipboard. */
  onCopy?: () => void;
  /** Duplicate the node / group (with its members) in place. */
  onDuplicate?: () => void;
  /** Ungroup the group (group target only). */
  onUngroup?: () => void;
  /** Hand the node, or the group's members, to the agent. */
  onAddToAgent?: () => void;
  /** Shown but held still: the chat is changing conversation. */
  addToAgentDisabled?: boolean;
  /** Open the node's annotations (image, video and audio nodes); absent leaves the item out. */
  onAnnotate?: () => void;
  /** Whether this node is a picture, which can be a panorama (inner#1696). */
  panoramaOffered?: boolean;
  /** Look around the panorama this node shows; absent disables the item rather than hiding it: the node holds none, or its size is not read yet. */
  onViewPanorama?: () => void;
  /** The person may only read: the menu holds the panorama viewer and Annotations, and nothing that changes the node. */
  readOnly?: boolean;
}

/**
 * The right-click menu for a single canvas node or group. A controlled
 * `DropdownMenu` anchored to a zero-size element pinned at the cursor
 * (ReactFlow's `onNodeContextMenu` gives a point, not an element Radix can
 * anchor to). A node offers generate / upload / tools (top block) then copy /
 * duplicate / rename / lock / delete; a group offers copy / duplicate (with its
 * members) / ungroup / rename / lock / delete. Tools is a submenu of the
 * mini-tools this node's kind offers. Two different questions decide what a
 * user sees. Whether this KIND of node is ever offered an item is answered
 * by leaving it out: `snapshotOffered`, `assetActionsOffered` and
 * `toolsOffered` drop Snapshot, the two asset items and Tools whole, and
 * Generate is dropped with its handler, because an item greyed on every text
 * node forever says "not right now" about something never on offer. Whether
 * THIS node can act on an item it is offered is answered by greying it:
 * Snapshot, Download, Understand, Tools and the panorama viewer render without
 * their handler and disable, the work being built and only the
 * material missing, which is also why their cursor refuses rather than saying
 * nothing. The rest — generate, reset, history, copy, duplicate, rename,
 * delete — render only when their handler is supplied.
 * Lock / unlock is always present for someone who may write. Shortcut hints are platform-aware via
 * {@link formatShortcut}.
 * @param root0 - Component props.
 * @param root0.open - Whether the menu is open.
 * @param root0.x - Viewport x to anchor the menu at.
 * @param root0.y - Viewport y to anchor the menu at.
 * @param root0.locked - Current lock state, selecting the lock / unlock label + icon.
 * @param root0.onOpenChange - Open-state change callback.
 * @param root0.onToggleLock - Toggle the node's lock state.
 * @param root0.target - Whether the menu targets a node or a group (picks items + wording).
 * @param root0.onRename - Enter inline rename.
 * @param root0.onDelete - Delete the node / group.
 * @param root0.onUpload - Fill / replace the node's content via the file picker (node target only).
 * @param root0.onReplace - Replace the node's content with a node picked on the canvas.
 * @param root0.onRecord - Open the record panel; absent leaves the item out.
 * @param root0.onGenerate - Open the Generate panel (content nodes that support it, e.g. image).
 * @param root0.onResetImage - Reset an image node to a fresh blank image (image nodes only).
 * @param root0.onOpenHistory - Open the node-history panel (content nodes only).
 * @param root0.snapshotOffered - Whether this node has a Snapshot item (text nodes only).
 * @param root0.onSnapshot - Keep a copy of what this node says right now; absent disables the item.
 * @param root0.assetActionsOffered - Whether this node holds an asset, which Download / Understand act on (text nodes hold words).
 * @param root0.onDownload - Download what this node is showing; absent disables the item rather than hiding it.
 * @param root0.onUnderstand - Read what this node is showing into a text node downstream; absent disables the item rather than hiding it.
 * @param root0.understanding - A press of Understand on this node is still waiting.
 * @param root0.onOpenSourceAnimation - Open the Motion result this video was exported from; absent leaves the item out.
 * @param root0.transcribeOffered - Whether this node's kind can carry speech, which Transcribe reads.
 * @param root0.onTranscribe - Open the transcribe panel; absent disables the item rather than hiding it.
 * @param root0.framesOffered - Whether the node is a video, whose first and last frame can be taken.
 * @param root0.framesPending - Whether the video cannot be read yet, which greys both items and still takes a press.
 * @param root0.onFrame - Take one of the two; absent disables both items.
 * @param root0.toolsOffered - Whether this node's kind has mini-tools; absent leaves the Tools row out.
 * @param root0.tools - The tools this node can run now; absent or empty greys the Tools row.
 * @param root0.onTool - Open the chosen tool's panel.
 * @param root0.onCopy - Copy the node / group (with its members).
 * @param root0.onDuplicate - Duplicate the node / group (with its members).
 * @param root0.onUngroup - Ungroup the group (group target only).
 * @param root0.onAddToAgent - Hand the node, or the group's members, to the agent.
 * @param root0.addToAgentDisabled - Hold the add-to-agent item still.
 * @param root0.onAnnotate - Open the node's annotations; absent leaves the item out.
 * @param root0.panoramaOffered - Whether the node is a picture, which can be a panorama.
 * @param root0.onViewPanorama - Look around the panorama this node shows; absent disables the item rather than hiding it.
 * @param root0.readOnly - The person may only read: the menu holds the panorama viewer and Annotations alone.
 * @returns The cursor-anchored node / group action menu.
 */
export const NodeContextMenu = React.memo(function NodeContextMenu({
  open,
  x,
  y,
  locked,
  target = 'node',
  onOpenChange,
  onToggleLock,
  onRename,
  onDelete,
  onUpload,
  onReplace,
  onRecord,
  onGenerate,
  onResetImage,
  onOpenHistory,
  snapshotOffered,
  assetActionsOffered = true,
  onSnapshot,
  onDownload,
  onUnderstand,
  understanding = false,
  onOpenSourceAnimation,
  transcribeOffered = false,
  onTranscribe,
  framesOffered = false,
  framesPending = false,
  onFrame,
  toolsOffered = false,
  tools,
  onTool,
  onCopy,
  onDuplicate,
  onUngroup,
  onAddToAgent,
  addToAgentDisabled = false,
  onAnnotate,
  panoramaOffered = false,
  onViewPanorama,
  readOnly = false,
}: NodeContextMenuProps): React.JSX.Element {
  const t = useTranslation();
  const isGroup = target === 'group';
  // Rename opens the node's inline editor, which must take the caret. If we
  // fired `onRename` from the item's `onSelect`, the editor would focus WHILE
  // the menu is still closing — its focus trap (held through the exit
  // animation) yanks the caret back, and on unmount it lands on <body>. So the
  // item only flags the intent; we run `onRename` from `onCloseAutoFocus`,
  // which fires after the menu has fully closed and its focus scope released,
  // preventing the default focus-restore so the editor keeps the caret.
  const renamePending = React.useRef(false);
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden='true'
          data-testid='node-context-anchor'
          style={{ position: 'fixed', left: x, top: y, height: 0, width: 0 }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='start'
        onCloseAutoFocus={(event) => {
          if (!renamePending.current) return;
          renamePending.current = false;
          event.preventDefault();
          onRename?.();
        }}
      >
        {/* Someone who may only read is offered what reads and nothing that
            changes the node: the panorama viewer and Annotations (inner#2222). */}
        {!readOnly && !isGroup && onUpload ? (
          <>
            {/* Generate is on the menu of a node kind that generates and
                nowhere else: the handler is passed exactly for those. */}
            {onGenerate ? (
              <DropdownMenuItem
                data-testid='node-menu-generate'
                onSelect={onGenerate}
              >
                <Sparkles className='me-2 h-4 w-4' aria-hidden='true' />
                {t('canvas.nodeMenu.generate')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem data-testid='node-menu-upload' onSelect={onUpload}>
              <Upload className='me-2 h-4 w-4' aria-hidden='true' />
              {t('canvas.nodeMenu.upload')}
            </DropdownMenuItem>
            {onReplace ? (
              <DropdownMenuItem data-testid='node-menu-replace' onSelect={onReplace}>
                <Replace className='me-2 h-4 w-4' aria-hidden='true' />
                {t('canvas.nodeMenu.replace')}
              </DropdownMenuItem>
            ) : null}
            {onRecord ? (
              <DropdownMenuItem data-testid='node-menu-record' onSelect={onRecord}>
                <Mic className='me-2 h-4 w-4' aria-hidden='true' />
                {t('canvas.nodeMenu.record')}
              </DropdownMenuItem>
            ) : null}
            {onResetImage ? (
              <DropdownMenuItem
                data-testid='node-menu-reset-image'
                onSelect={onResetImage}
              >
                <ImagePlus className='me-2 h-4 w-4' aria-hidden='true' />
                {t('canvas.nodeMenu.resetEmpty')}
              </DropdownMenuItem>
            ) : null}
            {onOpenHistory ? (
              <DropdownMenuItem
                data-testid='node-menu-history'
                onSelect={onOpenHistory}
              >
                <History className='me-2 h-4 w-4' aria-hidden='true' />
                {t('canvas.nodeMenu.history')}
              </DropdownMenuItem>
            ) : null}
            {snapshotOffered ? (
              <DropdownMenuItem
                disabled={!onSnapshot}
                data-testid='node-menu-snapshot'
                className='data-[disabled]:pointer-events-auto data-[disabled]:cursor-not-allowed'
                onSelect={onSnapshot}
              >
                <Bookmark className='me-2 h-4 w-4' aria-hidden='true' />
                {t('canvas.nodeMenu.snapshot')}
              </DropdownMenuItem>
            ) : null}
            {/* The two that act on the asset a node is showing. A node
                that holds words instead leaves both out: greying an
                item on every text node forever says "not right now" about
                something never going to be offered.
                On a node that does hold one, each is greyed while this
                particular node cannot act — the feature is built, what is
                missing is something to act on, so the pointer says "not
                here, not now" rather than reading as an inert label. The
                primitive turns pointer events off on a disabled item
                (`data-[disabled]:pointer-events-none`), which hands the cursor back to the
                menu underneath; turning them on again is what lets the
                cursor show. Radix still refuses the press: `onSelect` never
                fires on a disabled item. */}
            {assetActionsOffered ? (
              <>
                <DropdownMenuItem
                  disabled={!onDownload}
                  data-testid='node-menu-download'
                  className='data-[disabled]:pointer-events-auto data-[disabled]:cursor-not-allowed'
                  onSelect={onDownload}
                >
                  <Download className='me-2 h-4 w-4' aria-hidden='true' />
                  {t('canvas.nodeMenu.download')}
                </DropdownMenuItem>
                {/* What it produces lands on a new text node of its own,
                    which is why this is not an edit of the node it reads. */}
                <DropdownMenuItem
                  disabled={!onUnderstand || understanding}
                  aria-busy={understanding || undefined}
                  data-testid='node-menu-understand'
                  className='data-[disabled]:pointer-events-auto data-[disabled]:cursor-not-allowed'
                  onSelect={onUnderstand}
                >
                  {understanding ? (
                    <Loader2 className='me-2 h-4 w-4 animate-spin' aria-hidden='true' />
                  ) : (
                    <ScanText className='me-2 h-4 w-4' aria-hidden='true' />
                  )}
                  {t('canvas.nodeMenu.understand')}
                </DropdownMenuItem>
                {/* Opens a panel first: whether filler words stay is the
                    user's to say before anything is built. */}
                {transcribeOffered ? (
                  <DropdownMenuItem
                    disabled={!onTranscribe}
                    data-testid='node-menu-transcribe'
                    className='data-[disabled]:pointer-events-auto data-[disabled]:cursor-not-allowed'
                    onSelect={onTranscribe}
                  >
                    <Captions className='me-2 h-4 w-4' aria-hidden='true' />
                    {t('canvas.nodeMenu.transcribe')}
                  </DropdownMenuItem>
                ) : null}
                {framesOffered ? FRAMES.map(({ frame, Icon }) => (
                  <DropdownMenuItem
                    key={frame}
                    disabled={!onFrame}
                    aria-disabled={!onFrame || framesPending || undefined}
                    data-testid={`node-menu-${frame}-frame`}
                    className='data-[disabled]:pointer-events-auto data-[disabled]:cursor-not-allowed aria-disabled:opacity-50'
                    onSelect={() => onFrame?.(frame)}
                  >
                    <Icon className='me-2 h-4 w-4' aria-hidden='true' />
                    {t(`canvas.miniTool.videoUI.${frame}`)}
                  </DropdownMenuItem>
                )) : null}
              </>
            ) : null}
            {onOpenSourceAnimation ? (
              <DropdownMenuItem data-testid='node-menu-open-source-animation' onSelect={onOpenSourceAnimation}>
                <Undo2 className='me-2 h-4 w-4 rtl:-scale-x-100' aria-hidden='true' />
                {t('canvas.nodeMenu.openSourceAnimation')}
              </DropdownMenuItem>
            ) : null}
            {toolsOffered ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger
                  disabled={!onTool || !tools || tools.length === 0}
                  data-testid='node-menu-tools'
                  className='data-[disabled]:pointer-events-auto data-[disabled]:cursor-not-allowed'
                >
                  <Wrench className='me-2 h-4 w-4' aria-hidden='true' />
                  {t('canvas.nodeMenu.tools')}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {tools && onTool ? <ToolMenuItems tools={tools} onPick={onTool} testIdPrefix='node-menu-tool-' /> : null}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            <DropdownMenuSeparator />
          </>
        ) : null}
        {!isGroup && panoramaOffered ? (
          <DropdownMenuItem
            disabled={!onViewPanorama}
            data-testid='node-menu-view-panorama'
            className='data-[disabled]:pointer-events-auto data-[disabled]:cursor-not-allowed'
            onSelect={onViewPanorama}
          >
            <RectangleGoggles className='me-2 h-4 w-4' aria-hidden='true' />
            {t('canvas.nodeMenu.viewPanorama')}
          </DropdownMenuItem>
        ) : null}
        {!isGroup && onAnnotate ? (
          <>
            <DropdownMenuItem data-testid='node-menu-annotate' onSelect={onAnnotate}>
              <MessageCircle className='me-2 h-4 w-4' aria-hidden='true' />
              {t('canvas.nodeMenu.annotate')}
            </DropdownMenuItem>
            {readOnly ? null : <DropdownMenuSeparator />}
          </>
        ) : null}
        {readOnly ? null : <>
          {onCopy || onDuplicate ? (
            <>
              {onCopy ? (
                <DropdownMenuItem data-testid='node-menu-copy' onSelect={onCopy}>
                  <Copy className='me-2 h-4 w-4' aria-hidden='true' />
                  {t('canvas.contextMenu.copy')}
                  <DropdownMenuShortcut>
                    {formatShortcut(CANVAS_KEY_SHORTCUTS.copy)}
                  </DropdownMenuShortcut>
                </DropdownMenuItem>
              ) : null}
              {onDuplicate ? (
                <DropdownMenuItem
                  data-testid='node-menu-duplicate'
                  onSelect={onDuplicate}
                >
                  <CopyPlus className='me-2 h-4 w-4' aria-hidden='true' />
                  {t('canvas.contextMenu.duplicate')}
                  <DropdownMenuShortcut>
                    {formatShortcut(CANVAS_KEY_SHORTCUTS.duplicate)}
                  </DropdownMenuShortcut>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
            </>
          ) : null}
          {isGroup && onUngroup ? (
            <>
              <DropdownMenuItem
                data-testid='node-menu-ungroup'
                onSelect={onUngroup}
              >
                <Ungroup className='me-2 h-4 w-4' aria-hidden='true' />
                {t('canvas.group.ungroup')}
                <DropdownMenuShortcut>
                  {formatShortcut(CANVAS_KEY_SHORTCUTS.ungroup)}
                </DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          {onRename ? (
            <DropdownMenuItem
              data-testid='node-menu-rename'
              onSelect={() => {
                renamePending.current = true;
              }}
            >
              <Pencil className='me-2 h-4 w-4' aria-hidden='true' />
              {t('canvas.contextMenu.rename')}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            data-testid='node-menu-lock-toggle'
            onSelect={onToggleLock}
          >
            {locked ? (
              <Unlock className='me-2 h-4 w-4' aria-hidden='true' />
            ) : (
              <Lock className='me-2 h-4 w-4' aria-hidden='true' />
            )}
            {locked
              ? t(isGroup ? 'canvas.group.unlock' : 'canvas.nodeMenu.unlock')
              : t(isGroup ? 'canvas.group.lock' : 'canvas.nodeMenu.lock')}
          </DropdownMenuItem>
          {onAddToAgent ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-testid='node-menu-add-to-agent'
                disabled={addToAgentDisabled}
                onSelect={onAddToAgent}
              >
                <MessageSquarePlus className='me-2 h-4 w-4' aria-hidden='true' />
                {t('canvas.contextMenu.addToAgent')}
              </DropdownMenuItem>
            </>
          ) : null}
          {onDelete ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-testid='node-menu-delete'
                onSelect={onDelete}
              >
                <Trash2 className='me-2 h-4 w-4' aria-hidden='true' />
                {t(
                  isGroup
                    ? 'canvas.contextMenu.deleteGroup'
                    : 'canvas.contextMenu.deleteNode',
                )}
                <DropdownMenuShortcut>
                  {formatShortcut(CANVAS_KEY_SHORTCUTS.delete)}
                </DropdownMenuShortcut>
              </DropdownMenuItem>
            </>
          ) : null}
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
