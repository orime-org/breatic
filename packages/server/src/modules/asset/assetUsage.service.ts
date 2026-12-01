// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Account-level storage usage roll-up (#1826 §5.3): the account's personal Studio and every team Studio it currently
 * administers, summed raw. The judgement lives in domain beside the storage gate's verdict, which reads it.
 */

export { accountStorageUsage } from "@breatic/domain";
