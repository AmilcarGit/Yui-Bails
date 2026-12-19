export type PresenceKind = 'composing' | 'recording'

export type PresenceSocket = {
	sendPresenceUpdate: (type: PresenceKind | 'paused', toJid?: string) => Promise<void>
}

export type PresenceControllerOptions = {
	/**
	 * The indicator fades after a few seconds on its own, so while it is on it is sent again
	 * this often, in ms. Default 8000
	 */
	refreshMs?: number
	/** replaceable in tests */
	sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * Shows "typing…" or "recording audio…" in a chat for as long as you want, and turns it off again.
 * The indicator is cosmetic, so a failed update is ignored instead of breaking the bot.
 */
export const makePresenceController = (
	sock: PresenceSocket,
	{ refreshMs = 8000, sleep = defaultSleep }: PresenceControllerOptions = {}
) => {
	const active = new Map<string, ReturnType<typeof setInterval>>()

	const send = async (type: PresenceKind | 'paused', jid: string) => {
		try {
			await sock.sendPresenceUpdate(type, jid)
		} catch {
			// cosmetic: never fail because of it
		}
	}

	const clear = (jid: string) => {
		const timer = active.get(jid)
		if (timer) clearInterval(timer)
		return active.delete(jid)
	}

	const start = async (jid: string, type: PresenceKind) => {
		clear(jid)
		await send(type, jid)

		const timer = setInterval(() => void send(type, jid), refreshMs)
		;(timer as { unref?: () => void }).unref?.()
		active.set(jid, timer)
	}

	const stop = async (jid: string) => {
		if (clear(jid)) await send('paused', jid)
	}

	/** a duration in ms, or the text that is about to be sent (about 40 ms per character, 0.8 s to 8 s) */
	const durationOf = (ms: number | string) =>
		typeof ms === 'number' ? Math.max(0, ms) : Math.min(8000, Math.max(800, ms.length * 40))

	return {
		/** "typing…" until `stopTyping` */
		startTyping: (jid: string) => start(jid, 'composing'),
		stopTyping: (jid: string) => stop(jid),
		/** "recording audio…" until `stopRecording` */
		startRecording: (jid: string) => start(jid, 'recording'),
		stopRecording: (jid: string) => stop(jid),
		/** types for a while and stops: pass the milliseconds or the text you are going to send */
		simulateTyping: async (jid: string, ms: number | string) => {
			await start(jid, 'composing')
			await sleep(durationOf(ms))
			await stop(jid)
		},
		/** turns off every indicator that is on */
		stopAll: async () => {
			await Promise.all([...active.keys()].map(jid => stop(jid)))
		},
		/** chats with an indicator on right now */
		active: () => [...active.keys()]
	}
}

export type PresenceController = ReturnType<typeof makePresenceController>
