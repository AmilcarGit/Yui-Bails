import { Boom } from '@hapi/boom'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WAMessage, WAMessageUpdate } from '../../Types'
import { WAMessageStubType } from '../../Types'
import { findDeletedMessages } from '../../Utils/message-deleted'
import { makeMessageStore } from '../../Utils/message-store'
import { makePresenceController } from '../../Utils/presence'
import { makeSendExtras } from '../../Utils/send-extras'

describe('makePresenceController', () => {
	beforeEach(() => {
		jest.useFakeTimers()
	})
	afterEach(() => {
		jest.useRealTimers()
	})

	const setup = () => {
		const sendPresenceUpdate = jest.fn<(type: string, jid?: string) => Promise<void>>().mockResolvedValue(undefined)
		const controller = makePresenceController({ sendPresenceUpdate: sendPresenceUpdate as never }, { refreshMs: 1000 })
		return { sendPresenceUpdate, controller }
	}

	it('shows typing, refreshes it while on and pauses when stopped', async () => {
		const { sendPresenceUpdate, controller } = setup()
		await controller.startTyping('1@s.whatsapp.net')
		expect(sendPresenceUpdate).toHaveBeenLastCalledWith('composing', '1@s.whatsapp.net')

		await jest.advanceTimersByTimeAsync(2500)
		expect(sendPresenceUpdate).toHaveBeenCalledTimes(3)
		expect(controller.active()).toEqual(['1@s.whatsapp.net'])

		await controller.stopTyping('1@s.whatsapp.net')
		expect(sendPresenceUpdate).toHaveBeenLastCalledWith('paused', '1@s.whatsapp.net')
		await jest.advanceTimersByTimeAsync(3000)
		expect(sendPresenceUpdate).toHaveBeenCalledTimes(4)
		expect(controller.active()).toEqual([])
	})

	it('shows recording audio', async () => {
		const { sendPresenceUpdate, controller } = setup()
		await controller.startRecording('1@s.whatsapp.net')
		expect(sendPresenceUpdate).toHaveBeenCalledWith('recording', '1@s.whatsapp.net')
		await controller.stopAll()
		expect(sendPresenceUpdate).toHaveBeenLastCalledWith('paused', '1@s.whatsapp.net')
	})

	it('stopping a chat that is not on sends nothing', async () => {
		const { sendPresenceUpdate, controller } = setup()
		await controller.stopTyping('1@s.whatsapp.net')
		expect(sendPresenceUpdate).not.toHaveBeenCalled()
	})

	it('simulateTyping waits the given time, then stops', async () => {
		const sleep = jest.fn<(ms: number) => Promise<void>>().mockResolvedValue(undefined)
		const sendPresenceUpdate = jest.fn<(type: string, jid?: string) => Promise<void>>().mockResolvedValue(undefined)
		const controller = makePresenceController({ sendPresenceUpdate: sendPresenceUpdate as never }, { sleep })

		await controller.simulateTyping('1@s.whatsapp.net', 1500)
		await controller.simulateTyping('1@s.whatsapp.net', 'a'.repeat(50))
		await controller.simulateTyping('1@s.whatsapp.net', 'hola')

		expect(sleep.mock.calls.map(call => call[0])).toEqual([1500, 2000, 800])
		expect(sendPresenceUpdate.mock.calls.map(call => call[0])).toEqual([
			'composing',
			'paused',
			'composing',
			'paused',
			'composing',
			'paused'
		])
	})

	it('ignores a failing presence update', async () => {
		const sendPresenceUpdate = jest
			.fn<(type: string, jid?: string) => Promise<void>>()
			.mockRejectedValue(new Error('x'))
		const controller = makePresenceController({ sendPresenceUpdate: sendPresenceUpdate as never })
		await expect(controller.startTyping('1@s.whatsapp.net')).resolves.toBeUndefined()
		await controller.stopAll()
	})
})

describe('message store entries', () => {
	it('keeps the key together with the content', () => {
		const store = makeMessageStore()
		const key = { remoteJid: '1@g.us', id: 'A', participant: '2@s.whatsapp.net' }
		store.save({ key, message: { conversation: 'hola' } })
		expect(store.entry({ id: 'A' })).toEqual({ key, message: { conversation: 'hola' } })
		expect(store.entry({ id: 'Z' })).toBeUndefined()
		expect(store.get({ id: 'A' })).toEqual({ conversation: 'hola' })
	})
})

describe('findDeletedMessages', () => {
	const revoke = (id: string, extra: Record<string, unknown> = {}) =>
		({
			key: { remoteJid: '1@g.us', id, participant: '3@s.whatsapp.net', ...extra },
			update: { message: null, messageStubType: WAMessageStubType.REVOKE }
		}) as unknown as WAMessageUpdate

	it('returns what the message said and who deleted it', () => {
		const store = makeMessageStore()
		store.save({
			key: { remoteJid: '1@g.us', id: 'A', participant: '2@s.whatsapp.net' },
			message: { conversation: 'secreto' }
		} as WAMessage)

		const [deleted] = findDeletedMessages([revoke('A')], { entryOf: key => store.entry(key), now: () => 5 })
		expect(deleted).toEqual({
			key: { remoteJid: '1@g.us', id: 'A', participant: '2@s.whatsapp.net' },
			message: { conversation: 'secreto' },
			deletedBy: '3@s.whatsapp.net',
			at: 5
		})
	})

	it('still reports a message the bot never saw, without its content', () => {
		const [deleted] = findDeletedMessages([revoke('B')], { entryOf: () => undefined })
		expect(deleted?.message).toBeUndefined()
		expect(deleted?.key.id).toBe('B')
	})

	it('uses the chat in 1-to-1 chats and my own number when I deleted it', () => {
		const direct = revoke('C', { remoteJid: '9@s.whatsapp.net', participant: undefined })
		const mine = revoke('D', { remoteJid: '9@s.whatsapp.net', participant: undefined, fromMe: true })
		const found = findDeletedMessages([direct, mine], { selfJid: '7@s.whatsapp.net' })
		expect(found.map(item => item.deletedBy)).toEqual(['9@s.whatsapp.net', '7@s.whatsapp.net'])
	})

	it('ignores other updates', () => {
		const read = { key: { id: 'E' }, update: { status: 4 } } as unknown as WAMessageUpdate
		expect(findDeletedMessages([read], {})).toEqual([])
	})
})

describe('sendStatus', () => {
	const setup = () => {
		const sendMessage = jest
			.fn<(jid: string, content: any, options?: any) => Promise<WAMessage | undefined>>()
			.mockResolvedValue({ key: { id: 'S', remoteJid: 'status@broadcast' } } as WAMessage)
		return { sendMessage, extras: makeSendExtras({ sendMessage }) }
	}

	it('publishes a text status for the given people, with color and font', async () => {
		const { sendMessage, extras } = setup()
		await extras.sendStatus(
			{ text: 'hola' },
			{ jids: ['51 999 888 777', '5199@s.whatsapp.net', '51999888777'], backgroundColor: '#112233', font: 2 }
		)

		expect(sendMessage).toHaveBeenCalledWith(
			'status@broadcast',
			{ text: 'hola' },
			{
				statusJidList: ['51999888777@s.whatsapp.net', '5199@s.whatsapp.net'],
				backgroundColor: '#112233',
				font: 2
			}
		)
	})

	it('sends a voice note as ptt with a default background', async () => {
		const { sendMessage, extras } = setup()
		await extras.sendStatus({ audio: { url: 'x.ogg' } }, { jids: ['5199'] })
		expect(sendMessage).toHaveBeenCalledWith(
			'status@broadcast',
			{ audio: { url: 'x.ogg' }, ptt: true },
			expect.objectContaining({ backgroundColor: '#315575' })
		)
	})

	it('sends images and videos untouched', async () => {
		const { sendMessage, extras } = setup()
		await extras.sendStatus({ image: { url: 'a.jpg' }, caption: 'hey' }, { jids: ['5199'] })
		expect(sendMessage.mock.calls[0]?.[1]).toEqual({ image: { url: 'a.jpg' }, caption: 'hey' })
	})

	it('rejects a status nobody can see or with nothing to show', async () => {
		const { sendMessage, extras } = setup()
		await expect(extras.sendStatus({ text: 'x' }, { jids: [] })).rejects.toThrow(Boom)
		await expect(extras.sendStatus({ text: '  ' }, { jids: ['5199'] })).rejects.toThrow('cannot be empty')
		await expect(extras.sendStatus({} as never, { jids: ['5199'] })).rejects.toThrow('needs `text`')
		expect(sendMessage).not.toHaveBeenCalled()
	})

	it('fails when WhatsApp does not answer with a message', async () => {
		const { sendMessage, extras } = setup()
		sendMessage.mockResolvedValueOnce(undefined)
		await expect(extras.sendStatus({ text: 'x' }, { jids: ['5199'] })).rejects.toThrow('did not accept')
	})
})
