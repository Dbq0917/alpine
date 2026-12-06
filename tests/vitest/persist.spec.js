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
    vi.restoreAllMocks()
})

describe('persist', () => {
    it('fills new fields in a persisted object from the defaults', () => {
        let storage = createStorage({
            table: JSON.stringify({
                filter: 'open',
                page: 3,
                expanded: [7],
            }),
        })
        let initial = {
            filter: 'all',
            page: 1,
            expanded: [],
            cursor: null,
            scrollTop: 0,
        }
        let value = clone(initial)
        let { Alpine } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        expect(value).toEqual({
            filter: 'open',
            page: 3,
            expanded: [7],
            cursor: null,
            scrollTop: 0,
        })
        expect(JSON.parse(storage.getItem('table'))).toEqual(value)

        stop()
    })

    it('keeps old fields while replacing values with the wrong type', () => {
        let storage = createStorage({
            table: JSON.stringify({
                filter: 42,
                page: '3',
                expanded: [7],
                scrollTop: 120,
            }),
        })
        let initial = {
            filter: '',
            page: 1,
            expanded: [],
            scrollTop: 0,
            cursor: null,
        }
        let value = clone(initial)
        let { Alpine } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        expect(value).toEqual({
            filter: '',
            page: 1,
            expanded: [7],
            scrollTop: 120,
            cursor: null,
        })

        stop()
    })

    it('recovers a bare legacy string and rewrites the current JSON format', () => {
        let storage = createStorage({ note: 'legacy note' })
        let value = 'default'
        let { Alpine } = installAlpine()

        let stop = Alpine.persist('note', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        expect(value).toBe('legacy note')
        expect(storage.getItem('note')).toBe(JSON.stringify('legacy note'))

        stop()
    })

    it('decodes a doubly encoded legacy payload when it matches the new shape', () => {
        let storage = createStorage({
            table: JSON.stringify(JSON.stringify({ page: 2, expanded: [4] })),
        })
        let initial = { page: 1, expanded: [], cursor: null }
        let value = clone(initial)
        let { Alpine } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        expect(value).toEqual({ page: 2, expanded: [4], cursor: null })
        expect(JSON.parse(storage.getItem('table'))).toEqual(value)

        stop()
    })

    it('applies changes from another tab and reflects them immediately', () => {
        let storage = createStorage({
            table: JSON.stringify({ page: 1, expanded: [], cursor: null }),
        })
        let window = createWindow()
        globalThis.window = window
        let value = { page: 1, expanded: [], cursor: null }
        let { Alpine } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        let remote = { page: 3, expanded: [9], cursor: '9' }

        storage.setItem('table', JSON.stringify(remote))
        window.dispatchStorage({
            key: 'table',
            newValue: JSON.stringify(remote),
            storageArea: storage,
        })

        expect(value).toEqual(remote)

        stop()
    })

    it('does not let a stale tab overwrite a row expanded in the active tab', async () => {
        vi.useFakeTimers()

        let initial = { page: 1, expanded: [], cursor: null, scrollTop: 0 }
        let storage = createStorage({
            table: JSON.stringify(initial),
        })
        let window = createWindow()
        globalThis.window = window
        let value = clone(initial)
        let { Alpine, notify } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        value.expanded = [11]
        notify()

        await vi.advanceTimersByTimeAsync(100)

        expect(JSON.parse(storage.getItem('table'))).toEqual({
            page: 1,
            expanded: [11],
            cursor: null,
            scrollTop: 0,
        })

        let stale = { page: 4, expanded: [], cursor: null, scrollTop: 90 }

        storage.setItem('table', JSON.stringify(stale))
        window.dispatchStorage({
            key: 'table',
            newValue: JSON.stringify(stale),
            storageArea: storage,
        })

        expect(value).toEqual({
            page: 4,
            expanded: [11],
            cursor: null,
            scrollTop: 90,
        })
        expect(JSON.parse(storage.getItem('table'))).toEqual(value)

        stop()
    })

    it('keeps an active local change while applying other remote fields', async () => {
        vi.useFakeTimers()

        let initial = { page: 1, expanded: [], cursor: null }
        let storage = createStorage({
            table: JSON.stringify(initial),
        })
        let window = createWindow()
        globalThis.window = window
        let value = clone(initial)
        let { Alpine, notify } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        value.expanded = [3]
        notify()

        let remote = { page: 2, expanded: [4], cursor: '4' }

        storage.setItem('table', JSON.stringify(remote))
        window.dispatchStorage({
            key: 'table',
            newValue: JSON.stringify(remote),
            storageArea: storage,
        })

        expect(value).toEqual({
            page: 2,
            expanded: [3],
            cursor: '4',
        })
        expect(JSON.parse(storage.getItem('table'))).toEqual(value)

        await vi.advanceTimersByTimeAsync(100)

        expect(JSON.parse(storage.getItem('table'))).toEqual(value)

        stop()
    })

    it('ignores storage events for another key or storage area', () => {
        let storage = createStorage({
            table: JSON.stringify({ page: 1 }),
        })
        let otherStorage = createStorage()
        let window = createWindow()
        globalThis.window = window
        let value = { page: 1 }
        let { Alpine } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        window.dispatchStorage({
            key: 'other',
            newValue: JSON.stringify({ page: 2 }),
            storageArea: storage,
        })
        window.dispatchStorage({
            key: 'table',
            newValue: JSON.stringify({ page: 3 }),
            storageArea: otherStorage,
        })

        expect(value).toEqual({ page: 1 })

        stop()
    })

    it('resets to the default when another tab removes the value', () => {
        let storage = createStorage({
            table: JSON.stringify({ page: 2, expanded: [4] }),
        })
        let window = createWindow()
        globalThis.window = window
        let initial = { page: 1, expanded: [] }
        let value = clone(initial)
        let { Alpine } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        storage.removeItem('table')
        window.dispatchStorage({
            key: 'table',
            newValue: null,
            storageArea: storage,
        })

        expect(value).toEqual(initial)
        expect(storage.getItem('table')).toBe(null)

        stop()
    })

    it('reports a rejected write and keeps the local value usable', async () => {
        vi.useFakeTimers()

        let initial = { page: 1, expanded: [] }
        let storage = createStorage({
            table: JSON.stringify(initial),
        })
        storage.setItem = () => {
            throw new DOMException('Storage is full', 'QuotaExceededError')
        }
        let errors = []
        let window = createWindow()
        let onError = vi.fn()

        window.addEventListener('alpine:persist-error', event => errors.push(event.detail))
        globalThis.window = window
        vi.spyOn(console, 'error').mockImplementation(() => {})

        let value = clone(initial)
        let { Alpine, notify } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage, { onError })

        value.page = 3
        notify()

        await vi.advanceTimersByTimeAsync(100)

        expect(value.page).toBe(3)
        expect(onError).toHaveBeenCalledTimes(1)
        expect(onError).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'QuotaExceededError' }),
            expect.objectContaining({ key: 'table', storage }),
        )
        expect(errors).toHaveLength(1)
        expect(errors[0]).toMatchObject({
            key: 'table',
            value: { page: 3, expanded: [] },
            storage,
        })
        expect(errors[0].error.name).toBe('QuotaExceededError')

        stop()
    })

    it('coalesces rapid writes into one trailing write', async () => {
        vi.useFakeTimers()

        let storage = createStorage({
            table: JSON.stringify({ page: 1 }),
        })
        let window = createWindow()
        globalThis.window = window
        let value = { page: 1 }
        let writes = 0
        let counting = countingStorage(storage, () => writes++)
        let { Alpine, notify } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, counting)

        value.page = 2
        notify()
        value.page = 3
        notify()
        value.page = 4
        notify()

        expect(writes).toBe(0)

        await vi.advanceTimersByTimeAsync(100)

        expect(writes).toBe(1)
        expect(storage.getItem('table')).toBe(JSON.stringify({ page: 4 }))

        stop()
    })

    it('falls back safely when storage rejects reads and writes', async () => {
        vi.useFakeTimers()

        let storage = {
            getItem() { throw new Error('SecurityError') },
            setItem() { throw new DOMException('Storage is full', 'QuotaExceededError') },
            removeItem() { throw new Error('SecurityError') },
        }
        let window = createWindow()
        globalThis.window = window
        vi.spyOn(console, 'error').mockImplementation(() => {})

        let value = { page: 1 }
        let { Alpine, notify } = installAlpine()

        let stop = Alpine.persist('table', {
            get: () => value,
            set: next => { value = next },
        }, storage)

        expect(stop).toBeTypeOf('function')

        value.page = 2

        expect(() => notify()).not.toThrow()

        await vi.advanceTimersByTimeAsync(100)

        expect(value.page).toBe(2)

        stop()
    })

    it('supports $persist with an error handler', async () => {
        vi.useFakeTimers()

        let initial = { page: 1 }
        let storage = createStorage({
            table: JSON.stringify(initial),
        })
        storage.setItem = () => {
            throw new DOMException('Storage is full', 'QuotaExceededError')
        }
        let onError = vi.fn()
        let window = createWindow()
        globalThis.window = window
        vi.spyOn(console, 'error').mockImplementation(() => {})
        let { Alpine, notify, cleanup } = installAlpine()
        let data = {
            table: Alpine.$persist(initial).as('table').using(storage).onError(onError),
        }

        initInterceptors(data, callback => cleanup(callback))

        data.table.page = 2
        notify()

        await vi.advanceTimersByTimeAsync(100)

        expect(data.table.page).toBe(2)
        expect(onError).toHaveBeenCalledTimes(1)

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
        dispatchEvent(event) {
            listeners.get(event.type)?.forEach(callback => callback(event))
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

function clone(value) {
    return JSON.parse(JSON.stringify(value))
}
