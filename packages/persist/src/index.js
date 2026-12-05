const DEBOUNCE_DELAY = 100
const NO_WRITE = {}

export default function (Alpine) {
    let fallbackStorage = createMemoryStorage()

    let persist = () => {
        let alias
        let storage = getDefaultStorage(fallbackStorage)

        return Alpine.interceptor((initialValue, getter, setter, path, key, cleanup = () => {}) => {
            let lookup = alias || `_x_${path}`

            return bindPersistence({
                Alpine,
                storage,
                key: lookup,
                initialValue,
                getter,
                setter,
                cleanup,
            })
        }, func => {
            func.as = key => { alias = key; return func },
            func.using = target => { storage = target; return func }
        })
    }

    Object.defineProperty(Alpine, '$persist', { get: () => persist() })
    Alpine.magic('persist', persist)
    Alpine.persist = (key, { get, set }, storage = getDefaultStorage(fallbackStorage)) => {
        let stop

        bindPersistence({
            Alpine,
            storage,
            key,
            initialValue: get(),
            getter: get,
            setter: set,
            cleanup: callback => stop = callback,
        })

        return () => stop?.()
    }
}

function bindPersistence({ Alpine, storage, key, initialValue, getter, setter, cleanup }) {
    let registerCleanup = typeof cleanup === 'function' ? cleanup : () => {}
    let fallbackValue = cloneValue(initialValue)
    let writer = createWriter(key, storage)
    let remoteJSON = NO_WRITE
    let lastJSON = NO_WRITE
    let stopped = false

    let stored = readStoredValue(key, storage, initialValue)

    if (! stored.found) {
        setter(fallbackValue)
        lastJSON = writer.writeNow(fallbackValue)
    } else if (stored.invalid) {
        safeRemoveItem(key, storage)
        setter(fallbackValue)
        lastJSON = writer.writeNow(fallbackValue)
    } else {
        setter(stored.value)

        if (stored.needsWrite) {
            lastJSON = writer.writeNow(stored.value)
        } else {
            lastJSON = toJSON(stored.value)
        }
    }

    let stopListening = listenForStorageChanges(storage, key, event => {
        if (stopped) return

        applyRemoteValue(event)
    })

    let stopUnloading = listenForUnload(() => writer.flush())

    let effect = Alpine.effect(() => {
        if (stopped) {
            writer.cancel()

            return
        }

        let value = getter()

        // Keep Alpine's existing behavior of writing the observed value back.
        setter(value)

        let json = toJSON(value)

        if (remoteJSON !== NO_WRITE) {
            if (sameJSON(json, remoteJSON)) {
                remoteJSON = NO_WRITE

                return
            }

            remoteJSON = NO_WRITE
        }

        if (json === NO_WRITE || sameJSON(json, lastJSON)) {
            writer.cancel()

            return
        }

        // Clearing a value should take effect immediately instead of waiting
        // for the debounce window.
        if (json === undefined) {
            lastJSON = writer.writeNow(value)
        } else {
            writer.schedule(value)
        }
    })

    registerCleanup(() => {
        if (stopped) return

        stopped = true

        writer.flush()

        if (effect !== undefined && typeof Alpine.release === 'function') Alpine.release(effect)

        stopListening()
        stopUnloading()
    })

    return stored.found && ! stored.invalid ? stored.value : fallbackValue

    function applyRemoteValue(event) {
        if (event.key !== key && event.key !== null) return

        // A plain StorageEvent may omit storageArea in tests and older
        // polyfills, so only reject an explicitly different area.
        if (event.storageArea && event.storageArea !== storage) return

        writer.cancel()

        if (event.newValue === null || event.newValue === undefined) {
            safeRemoveItem(key, storage)

            // A delete should reset the local value, but must not immediately
            // write the default back and undo the delete.
            let value = cloneValue(initialValue)
            let json = toJSON(value)

            lastJSON = json
            remoteJSON = json

            setter(value)

            return
        }

        let remote = parseStoredValue(event.newValue, initialValue)

        if (remote.invalid) {
            safeRemoveItem(key, storage)

            let value = cloneValue(initialValue)
            let json = toJSON(value)

            lastJSON = json
            remoteJSON = json

            setter(value)
            writer.writeNow(value)

            return
        }

        let value = remote.value
        let json = toJSON(value)

        lastJSON = json
        remoteJSON = json

        setter(value)

        if (remote.needsWrite) writer.writeNow(value)
    }
}

function createWriter(key, storage) {
    let timeout
    let pending = false
    let pendingValue

    return {
        schedule(value) {
            pending = true
            pendingValue = value

            clearTimeout(timeout)

            timeout = setTimeout(() => {
                timeout = undefined
                pending = false

                writeValue(key, pendingValue, storage)
                pendingValue = undefined
            }, DEBOUNCE_DELAY)
        },
        writeNow(value) {
            clearTimeout(timeout)
            timeout = undefined
            pending = false
            pendingValue = undefined

            return writeValue(key, value, storage)
        },
        cancel() {
            clearTimeout(timeout)
            timeout = undefined
            pending = false
            pendingValue = undefined
        },
        flush() {
            if (! pending) return

            this.writeNow(pendingValue)
        },
    }
}

function writeValue(key, value, storage) {
    let json = toJSON(value)

    if (json === NO_WRITE) return NO_WRITE

    // Avoid persisting "undefined" values. JSON.stringify(undefined) returns
    // undefined, which the storage API coerces into the string "undefined".
    // On the next page load, JSON.parse("undefined") would throw and break
    // the component that initialized that persisted value.
    if (json === undefined) {
        safeRemoveItem(key, storage)

        return json
    }

    safeSetItem(key, json, storage)

    return json
}

function readStoredValue(key, storage, initialValue) {
    let result = safeGetItem(key, storage)

    if (! result.ok) return { found: false }

    return parseStoredValue(result.value, initialValue)
}

function parseStoredValue(raw, initialValue) {
    if (raw === null || raw === undefined) return { found: false }
    if (typeof raw !== 'string') return { found: true, invalid: true }
    if (raw === 'undefined') return { found: true, invalid: true }

    let value

    try {
        value = JSON.parse(raw)
    } catch (e) {
        // Very old versions of the plugin stored bare strings. Only recover
        // that shape when the new default is also a string, so corrupted JSON
        // for an object/array falls back to the safe default instead.
        if (typeof initialValue === 'string' && ! looksLikeJSON(raw)) {
            return { found: true, value: raw, needsWrite: true }
        }

        return { found: true, invalid: true }
    }

    if (! isCompatibleValue(value, initialValue)) {
        // Some older integrations persisted a JSON string containing the
        // actual payload. If decoding one more layer produces the new shape,
        // preserve the data and rewrite it in the current format.
        if (typeof value === 'string') {
            try {
                let migrated = JSON.parse(value)

                if (isCompatibleValue(migrated, initialValue)) {
                    return { found: true, value: migrated, needsWrite: true }
                }
            } catch (e) {}
        }

        return {
            found: true,
            value: cloneValue(initialValue),
            needsWrite: true,
        }
    }

    return { found: true, value }
}

function isCompatibleValue(value, initialValue) {
    // A null/undefined default is a blank slate and can accept any persisted
    // shape. This is common when the stored value is populated at runtime.
    if (initialValue === null || initialValue === undefined) return true

    if (Array.isArray(initialValue)) return Array.isArray(value)

    if (typeof initialValue === 'object') {
        return typeof value === 'object' && value !== null && ! Array.isArray(value)
    }

    return typeof value === typeof initialValue
}

function looksLikeJSON(value) {
    if (value === '') return false

    let first = value[0]

    return first === '{' || first === '[' || first === '"' ||
        value === 'true' || value === 'false' || value === 'null'
}

function listenForStorageChanges(storage, key, callback) {
    let target = getEventTarget()

    if (! target || typeof target.addEventListener !== 'function') return () => {}

    let listener = event => callback(event)

    target.addEventListener('storage', listener)

    return () => {
        if (typeof target.removeEventListener === 'function') {
            target.removeEventListener('storage', listener)
        }
    }
}

function listenForUnload(callback) {
    let target = getEventTarget()

    if (! target || typeof target.addEventListener !== 'function') return () => {}

    target.addEventListener('pagehide', callback)
    target.addEventListener('beforeunload', callback)

    return () => {
        if (typeof target.removeEventListener !== 'function') return

        target.removeEventListener('pagehide', callback)
        target.removeEventListener('beforeunload', callback)
    }
}

function safeGetItem(key, storage) {
    try {
        if (! storage || typeof storage.getItem !== 'function') {
            return { ok: false, value: null }
        }

        return { ok: true, value: storage.getItem(key) }
    } catch (e) {
        return { ok: false, value: null }
    }
}

function safeSetItem(key, value, storage) {
    try {
        if (! storage || typeof storage.setItem !== 'function') return false

        storage.setItem(key, value)

        return true
    } catch (e) {
        return false
    }
}

function safeRemoveItem(key, storage) {
    try {
        if (! storage || typeof storage.removeItem !== 'function') return false

        storage.removeItem(key)

        return true
    } catch (e) {
        return false
    }
}

function toJSON(value) {
    if (value === undefined) return undefined

    try {
        return JSON.stringify(value)
    } catch (e) {
        return NO_WRITE
    }
}

function sameJSON(a, b) {
    return a === b
}

function cloneValue(value) {
    if (value === null || typeof value !== 'object') return value

    try {
        return JSON.parse(JSON.stringify(value))
    } catch (e) {
        return value
    }
}

function getDefaultStorage(fallbackStorage) {
    try {
        let globalStorage = localStorage

        if (globalStorage && typeof globalStorage.getItem === 'function') return globalStorage
    } catch (e) {}

    try {
        if (typeof window !== 'undefined' && window.localStorage &&
            typeof window.localStorage.getItem === 'function') {
            return window.localStorage
        }
    } catch (e) {}

    return fallbackStorage
}

function createMemoryStorage() {
    let values = new Map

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

function getEventTarget() {
    try {
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            return window
        }

        if (typeof globalThis !== 'undefined' && typeof globalThis.addEventListener === 'function') {
            return globalThis
        }
    } catch (e) {}

    return null
}
