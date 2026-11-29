/** A protobuf Timestamp or Duration as the generated types hold it. */
export interface ProtoTime {
	seconds: bigint;
	nanos: number;
}

/** Converts a Date or an RFC 3339 string into a protobuf Timestamp. */
export function toTimestamp(t: Date | string): ProtoTime {
	const d = typeof t === 'string' ? new Date(t) : t;
	const ms = d.getTime();
	if (Number.isNaN(ms)) {
		throw new Error(`"${String(t)}" is not a valid time`);
	}
	const seconds = Math.floor(ms / 1000);
	return { seconds: BigInt(seconds), nanos: (ms - seconds * 1000) * 1_000_000 };
}

/** Converts a protobuf Timestamp into a Date (millisecond precision). */
export function fromTimestamp(t: ProtoTime): Date {
	return new Date(Number(t.seconds) * 1000 + Math.floor(t.nanos / 1_000_000));
}

/** A whole number of seconds, or a protobuf Duration. */
export type DurationInput = number | ProtoTime;

/** Converts seconds into a protobuf Duration. */
export function toDuration(d: DurationInput): ProtoTime {
	if (typeof d !== 'number') {
		return d;
	}
	if (!Number.isFinite(d) || d < 0) {
		throw new Error(`duration ${d} must be a positive number of seconds`);
	}
	const seconds = Math.floor(d);
	return { seconds: BigInt(seconds), nanos: Math.round((d - seconds) * 1e9) };
}
