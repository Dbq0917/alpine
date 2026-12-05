import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initInterceptors, interceptor } from '../../packages/alpinejs/src/interceptor'
import persist from '../../packages/persist/src/index'

let originalWindow
let originalLocalStorage

beforeEach(() => {
    originalWindow = globalThis.window
    originalLocalStorage = globalThis.localStorage
})

afterEach(() => {
    if (originalWindow === undefined) {
        delete globalThis.window
    } else {
        globalThis.window = originalWindow
    }

    if (originalLocalStorage === undefined) {
        delete globalThis.localStorage
    } else {
        globalThis.localStorage = originalLocalStorage
    }

    vi.useRealTimers()
})

describe('persist cache', () => {
    it('updates immediately when another window changes the value', () => {
        let storage = createStorage({
            filter: JSON.stringify('left'),
        })
        let window = createWindow()
        globalThis.window = window
        let value = 'initial'
        let writes = 0
        let { Alpine, notify } = installAlpine()
        let storageForBinding = countingStorage(storage, () => writes++)
        let stop = Alpine.persist('filter', {
            get: () => value,
            set: next => { value = next },
        }, storageForBinding)

        expect(value).toBe('left')

        window.dispatchStorage({
            key: 'filter',
            newValue: JSON.stringify('right'),
            storageArea: storageForBinding,
        })

        expect(value).toBe('right')
        expect(storage.getItem('filter')).toBe(JSON.stringify('left'))

        notify()

        expect(writes).toBe(0)

        stop()
    })

    it('falls back safely when storage rejects reads and writes', () => {
        let storage = {
            getItem() { throw new Error('SecurityError') },
            setItem() { throw new DOMException('QuotaExceededError') },
            removeItem() { throw new Error('SecurityError') },
        }
        let window = createWindow()
        globalThis.window = window
        let value = 'default'
        let { notify, Alpine } = installAlpine()

        let stop = Alpine.persist('draft', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        expect(stop).toBeTypeOf('function')

        value = 'long draft'

        expect(() => notify()).not.toThrow()

        stop()
    })

    it('migrates an old string shape to the new object default', () => {
        let storage = createStorage({
            filter: JSON.stringify('old-value'),
        })
        let window = createWindow()
        globalThis.window = window
        let fallback = { query: '', page: 1 }
        let value = fallback
        let { Alpine } = installAlpine()

        let stop = Alpine.persist('filter', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        expect(value).toEqual(fallback)
        expect(JSON.parse(storage.getItem('filter'))).toEqual(fallback)

        stop()
    })

    it('recovers bare strings and removes unusable data', () => {
        let storage = createStorage({
            note: 'legacy note',
            malformed: '{not-json',
            broken: 'undefined',
        })
        let window = createWindow()
        globalThis.window = window
        let note = 'default'
        let malformed = { query: '' }
        let broken = []
        let { Alpine } = installAlpine()

        let stopNote = Alpine.persist('note', {
            get: () => note,
            set: next => { note = next },
        }, storage)
        let stopMalformed = Alpine.persist('malformed', {
            get: () => malformed,
            set: next => { malformed = next },
        }, storage)
        let stopBroken = Alpine.persist('broken', {
            get: () => broken,
            set: next => { broken = next },
        }, storage)

        expect(note).toBe('legacy note')
        expect(JSON.parse(storage.getItem('note'))).toBe('legacy note')
        expect(malformed).toEqual({ query: '' })
        expect(JSON.parse(storage.getItem('malformed'))).toEqual({ query: '' })
        expect(broken).toEqual([])
        expect(JSON.parse(storage.getItem('broken'))).toEqual([])

        stopNote()
        stopMalformed()
        stopBroken()
    })

    it('coalesces rapid changes into one trailing write', async () => {
        vi.useFakeTimers()

        let storage = createStorage({
            draft: JSON.stringify('initial'),
        })
        let window = createWindow()
        globalThis.window = window
        let value = 'initial'
        let writes = 0
        let { notify, Alpine } = installAlpine()

        let stop = Alpine.persist('draft', {
            get: () => value,
            set: next => { value = next },
        }, countingStorage(storage, () => writes++))

        value = 'a'
        notify()
        value = 'ab'
        notify()
        value = 'abc'
        notify()

        expect(writes).toBe(0)

        await vi.advanceTimersByTimeAsync(100)

        expect(writes).toBe(1)
        expect(storage.getItem('draft')).toBe(JSON.stringify('abc'))

        stop()
    })

    it('cancels a pending write when the value returns to the persisted value', async () => {
        vi.useFakeTimers()

        let storage = createStorage({
            draft: JSON.stringify('initial'),
        })
        let window = createWindow()
        globalThis.window = window
        let value = 'initial'
        let writes = 0
        let { notify, Alpine } = installAlpine()

        let stop = Alpine.persist('draft', {
            get: () => value,
            set: next => { value = next },
        }, countingStorage(storage, () => writes++))

        value = 'typing'
        notify()
        value = 'initial'
        notify()

        await vi.advanceTimersByTimeAsync(100)

        expect(writes).toBe(0)
        expect(storage.getItem('draft')).toBe(JSON.stringify('initial'))

        stop()
    })

    it('does not restore a value deleted by another window', async () => {
        vi.useFakeTimers()

        let storage = createStorage({
            item: JSON.stringify('old'),
        })
        let window = createWindow()
        globalThis.window = window
        let value = 'default'
        let { notify, Alpine } = installAlpine()

        let stop = Alpine.persist('item', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        value = 'unsaved'
        notify()

        storage.removeItem('item')
        window.dispatchStorage({
            key: 'item',
            newValue: null,
            storageArea: storage,
        })

        expect(value).toBe('default')

        await vi.advanceTimersByTimeAsync(100)
        notify()

        expect(storage.getItem('item')).toBe(null)

        stop()
    })

    it('works through the $persist interceptor', async () => {
        vi.useFakeTimers()

        let storage = createStorage({
            filter: JSON.stringify('saved'),
        })
        let window = createWindow()
        globalThis.window = window
        let { notify, cleanup, Alpine } = installAlpine()
        let data = {
            filter: Alpine.$persist('default').as('filter').using(storage),
        }

        initInterceptors(data, callback => cleanup(callback))

        expect(data.filter).toBe('saved')

        data.filter = 'typing'
        notify()

        await vi.advanceTimersByTimeAsync(100)

        expect(storage.getItem('filter')).toBe(JSON.stringify('typing'))

        cleanup()
    })

    it('uses window.localStorage when the global is unavailable', async () => {
        vi.useFakeTimers()

        let storage = createStorage({
            filter: JSON.stringify('from-window'),
        })
        let window = createWindow()
        window.localStorage = storage
        globalThis.window = window
        globalThis.localStorage = undefined
        let { notify, cleanup, Alpine } = installAlpine()
        let data = {
            filter: Alpine.$persist('default').as('filter'),
        }

        initInterceptors(data, callback => cleanup(callback))

        expect(data.filter).toBe('from-window')

        data.filter = 'from-input'
        notify()

        await vi.advanceTimersByTimeAsync(100)

        expect(storage.getItem('filter')).toBe(JSON.stringify('from-input'))

        cleanup()
    })
})

function installAlpine() {
    let effects = new Set
    let Alpine = {}

    Alpine.effect = callback => {
        effects.add(callback)
        callback()

        return callback
    }

    Alpine.release = callback => effects.delete(callback)
    Alpine.magic = () => {}
    Alpine.interceptor = interceptor

    persist(Alpine)

    let cleanupCallbacks = []
    let cleanup = callback => {
        cleanupCallbacks.push(callback)

        return () => cleanupCallbacks.forEach(run => run())
    }

    return {
        Alpine,
        notify: () => effects.forEach(callback => callback()),
        cleanup,
    }
}

function createWindow() {
    let listeners = new Map

    return {
        addEventListener(type, callback) {
            if (! listeners.has(type)) listeners.set(type, new Set)

            listeners.get(type).add(callback)
        },
        removeEventListener(type, callback) {
            listeners.get(type)?.delete(callback)
        },
        dispatchStorage(event) {
            listeners.get('storage')?.forEach(callback => callback(event))
        },
    }
}

function createStorage(initial = {}) {
    let values = new Map(Object.entries(initial))

    return {
        getItem(key) {
            return values.has(key) ? values.get(key) : null
        },
        setItem(key, value) {
            values.set(key, String(value))
        },
        removeItem(key) {
            values.delete(key)
        },
    }
}

function countingStorage(storage, onWrite) {
    return {
        ...storage,
        setItem(key, value) {
            onWrite()
            storage.setItem(key, value)
        },
        getItem: storage.getItem.bind(storage),
        removeItem: storage.removeItem.bind(storage),
    }
}
