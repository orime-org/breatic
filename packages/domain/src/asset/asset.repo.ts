// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Compatibility exports from the single backend asset repository. */
import { assetRepo } from "@breatic/core";

export { StorageKeyRetiredError, type MediaReadState, type RegisterAssetInput } from "@breatic/core";

/** The shared repository implementation of findByStudioAndHash. */
export const findByStudioAndHash: typeof assetRepo.findByStudioAndHash = assetRepo.findByStudioAndHash;
/** The shared repository implementation of findByStudioAndHashes. */
export const findByStudioAndHashes: typeof assetRepo.findByStudioAndHashes = assetRepo.findByStudioAndHashes;
/** The shared repository implementation of findLiveInStudio. */
export const findLiveInStudio: typeof assetRepo.findLiveInStudio = assetRepo.findLiveInStudio;
/** The shared repository implementation of findLiveByKeyInStudio. */
export const findLiveByKeyInStudio: typeof assetRepo.findLiveByKeyInStudio = assetRepo.findLiveByKeyInStudio;
/** The shared repository implementation of findLiveByKeysInStudio. */
export const findLiveByKeysInStudio: typeof assetRepo.findLiveByKeysInStudio = assetRepo.findLiveByKeysInStudio;
/** The shared repository implementation of findById. */
export const findById: typeof assetRepo.findById = assetRepo.findById;
/** The shared repository implementation of listProjectsReferencingStorageKey. */
export const listProjectsReferencingStorageKey: typeof assetRepo.listProjectsReferencingStorageKey = assetRepo.listProjectsReferencingStorageKey;
/** The shared repository implementation of listProjectsKeepingStorageKey. */
export const listProjectsKeepingStorageKey: typeof assetRepo.listProjectsKeepingStorageKey = assetRepo.listProjectsKeepingStorageKey;
/** The shared repository implementation of askMediaReadNow. */
export const askMediaReadNow: typeof assetRepo.askMediaReadNow = assetRepo.askMediaReadNow;
/** The shared repository implementation of fillUnreadMedia. */
export const fillUnreadMedia: typeof assetRepo.fillUnreadMedia = assetRepo.fillUnreadMedia;
/** The shared repository implementation of settleMediaRead. */
export const settleMediaRead: typeof assetRepo.settleMediaRead = assetRepo.settleMediaRead;
/** The shared repository implementation of findLiveByStorageKey. */
export const findLiveByStorageKey: typeof assetRepo.findLiveByStorageKey = assetRepo.findLiveByStorageKey;
/** The shared repository implementation of registerWithDedup. */
export const registerWithDedup: typeof assetRepo.registerWithDedup = assetRepo.registerWithDedup;
/** The shared repository implementation of registerManyWithDedup. */
export const registerManyWithDedup: typeof assetRepo.registerManyWithDedup = assetRepo.registerManyWithDedup;
/** The shared repository implementation of setCoverAsset. */
export const setCoverAsset: typeof assetRepo.setCoverAsset = assetRepo.setCoverAsset;
/** The shared repository implementation of findCoverOf. */
export const findCoverOf: typeof assetRepo.findCoverOf = assetRepo.findCoverOf;
/** The shared repository implementation of findCoverUrlOf. */
export const findCoverUrlOf: typeof assetRepo.findCoverUrlOf = assetRepo.findCoverUrlOf;
/** The shared repository implementation of findCoversOf. */
export const findCoversOf: typeof assetRepo.findCoversOf = assetRepo.findCoversOf;
/** The shared repository implementation of findByStorageKeys. */
export const findByStorageKeys: typeof assetRepo.findByStorageKeys = assetRepo.findByStorageKeys;
/** The shared repository implementation of usageByStudio. */
export const usageByStudio: typeof assetRepo.usageByStudio = assetRepo.usageByStudio;
/** The shared repository implementation of usageByStudios. */
export const usageByStudios: typeof assetRepo.usageByStudios = assetRepo.usageByStudios;
/** The shared repository implementation of hasLiveStorageKey. */
export const hasLiveStorageKey: typeof assetRepo.hasLiveStorageKey = assetRepo.hasLiveStorageKey;
/** The shared repository implementation of findLiveById. */
export const findLiveById: typeof assetRepo.findLiveById = assetRepo.findLiveById;
/** The shared repository implementation of findLiveManyInStudio. */
export const findLiveManyInStudio: typeof assetRepo.findLiveManyInStudio = assetRepo.findLiveManyInStudio;
