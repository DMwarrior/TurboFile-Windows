/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { TurboFileTransferDisplayStatus } from './turbofileTransferDisplay.js';

export interface ITurboFileTransferProgressViewInput {
	readonly status: TurboFileTransferDisplayStatus;
	readonly transferredBytes: number;
	/** Only supply a reliable total measured in the same units as transferredBytes. */
	readonly totalBytes?: number;
	readonly elapsedMs: number;
	readonly speedBytesPerSecond: number;
}

export interface ITurboFileTransferProgressView {
	readonly status: TurboFileTransferDisplayStatus | 'finishing';
	readonly transferredBytes: number;
	readonly totalBytes: number | undefined;
	readonly elapsedMs: number;
	readonly speedBytesPerSecond: number;
	readonly fraction: number | undefined;
	readonly percentage: number | undefined;
	readonly remainingMs: number | undefined;
}

/** Format only trustworthy measurements: no inferred directory totals or synthetic completion. */
export function getTurboFileTransferProgressView(input: ITurboFileTransferProgressViewInput): ITurboFileTransferProgressView {
	const transferredBytes = nonNegativeFinite(input.transferredBytes);
	const speedBytesPerSecond = nonNegativeFinite(input.speedBytesPerSecond);
	const totalBytes = input.totalBytes !== undefined && Number.isFinite(input.totalBytes) && input.totalBytes >= 0 ? input.totalBytes : undefined;
	const confirmed = input.status === 'success';
	const finishing = input.status === 'running' && totalBytes !== undefined && transferredBytes >= totalBytes;
	const fraction = totalBytes === undefined ? undefined : confirmed ? 1 : totalBytes === 0 ? 0 : Math.min(0.99, transferredBytes / totalBytes);
	const remainingMs = input.status === 'running' && totalBytes !== undefined && totalBytes > transferredBytes && speedBytesPerSecond > 0
		? (totalBytes - transferredBytes) / speedBytesPerSecond * 1000
		: undefined;
	return {
		status: finishing ? 'finishing' : input.status,
		transferredBytes,
		totalBytes,
		elapsedMs: nonNegativeFinite(input.elapsedMs),
		speedBytesPerSecond,
		fraction,
		percentage: fraction === undefined ? undefined : Math.floor(fraction * 100),
		remainingMs: remainingMs !== undefined && Number.isFinite(remainingMs) ? remainingMs : undefined
	};
}

function nonNegativeFinite(value: number): number {
	return Number.isFinite(value) && value > 0 ? value : 0;
}
