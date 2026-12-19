import type { WAMessage, WAMessageKey, WAMessageUpdate } from '../Types'
import { WAMessageStubType } from '../Types'

export type DeletedMessageEvent = {
	/** the message that was deleted (its original key when the bot had seen it) */
	key: WAMessageKey
	/** what it said, when the bot received it before it was deleted (see `messageStore`); otherwise `undefined` */
	message?: WAMessage['message']
	/** who deleted it */
	deletedBy?: string
	at: number
}

type EntryOf = (key: {
	id?: string | null
}) => { key: WAMessageKey; message: NonNullable<WAMessage['message']> } | undefined

/**
 * Picks the "deleted for everyone" notices out of `messages.update` and adds what the message
 * said. Messages deleted only "for me" never reach the bot, and nothing is known about messages
 * the bot did not see before they were deleted.
 */
export const findDeletedMessages = (
	updates: WAMessageUpdate[],
	{ entryOf, selfJid, now = Date.now }: { entryOf?: EntryOf; selfJid?: string; now?: () => number }
): DeletedMessageEvent[] => {
	const found: DeletedMessageEvent[] = []

	for (const { key, update } of updates) {
		if (update?.messageStubType !== WAMessageStubType.REVOKE || !key?.id) continue

		const stored = entryOf?.(key)
		found.push({
			key: stored?.key ?? key,
			message: stored?.message,
			deletedBy: key.participant || (key.fromMe ? selfJid : key.remoteJid) || undefined,
			at: now()
		})
	}

	return found
}
