// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The token a collaboration connection presents to say it only reads
 * (inner#1552). Identity still comes from the session cookie; this only asks
 * collab to open the connection read-only and give it no seat, so the browser
 * can read a Space the user has not opened without taking an editing seat.
 */
export const READ_ONLY_COLLAB_TOKEN = "__read_only__";

/**
 * The token the page a local Agent works through presents (inner#2487): it
 * edits and takes no editing seat, since it is its user's own hand and must
 * not demote the tab they have open. Collab honours it only while this user
 * has a local run in the project.
 */
export const LOCAL_AGENT_COLLAB_TOKEN = "__local_agent__";
