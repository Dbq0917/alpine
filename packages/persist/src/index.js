let DEBOUNCE_DELAY = 100
let NO_WRITE = {}
let WRITE_ERROR = {}

export default function (Alpine) {
    let fallbackStorage = createMemoryStorage()
    let warnedAboutStorage = false

    let persist = () => {
        let alias
        let storage
        let errorHandler

        let getStorage = () => {
            if (storage) return storage

            storage = getDefaultStorage(fallbackStorage)

            if (storage === fallbackStorage && ! warnedAboutStorage) {
                warnedAboutStorage = true

                console.warn('Alpine: $persist is using temporary storage since localStorage is unavailable.')
            }

            return storage
        }

        return Alpine.interceptor((initialValue, getter, setter, path, key, cleanup = () => {}) => {
            let lookup = alias || `_x_${path}`

            return bindPersistence({
                Alpine,
                storage: getStorage(),
                key: lookup,
                initialValue,
                getter,
                setter,
                cleanup,
                errorHandler,
            })
        }, func => {
            func.as = key => { alias = key; return func }
            func.using = target => { storage = target; return func }
            func.onError = handler => { errorHandler = handler; return func }
            func.catch = func.onError
        })
    }

    Object.defineProperty(Alpine, '$persist', { get: () => persist() })
    Alpine.magic('persist', persist)
    Alpine.persist = (key, { get, set }, storage = getDefaultStorage(fallbackStorage), options = {}) => {
        let stop

        bindPersistence({
            Alpine,
            storage,
            key,
            initialValue: get(),
            getter: get,
            setter: set,
            cleanup: callback => stop = callback,
            errorHandler: typeof options === 'function' ? options : options?.onError,
        })

        return () => stop?.()
    }
}

function bindPersistence({ Alpine, storage, key, initialValue, getter, setter, cleanup, errorHandler }) {
    let registerCleanup = typeof cleanup === 'function' ? cleanup : () => {}
    let fallbackValue = cloneValue(initialValue)
    let baseValue = cloneValue(initialValue)
    let lastJSON = NO_WRITE
    let suppressJSON = NO_WRITE
    let stopped = false
    let onWriteError = (value, error) => reportWriteError({ key, value, storage, error, errorHandler })
    let writer = createWriter(key, storage, onWriteError, (value, json) => {
        lastJSON = json
    })

    let stored = readStoredValue(key, storage, initialValue)

    if (stored.found && ! stored.invalid) {
        let value = stored.value

        baseValue = cloneValue(value)
        setter(value)

        if (stored.needsWrite) {
            let result = writer.writeNow(value)

            lastJSON = result.json
        } else {
            lastJSON = toJSON(value)
        }
    } else {
        if (stored.invalid) safeRemoveItem(key, storage)

        setter(fallbackValue)

        let result = writer.writeNow(fallbackValue)

        lastJSON = result.json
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

        // Preserve Alpine's existing behavior of writing the observed value
        // back into the component.
        setter(value)

        let serialized = serialize(value)

        if (serialized === WRITE_ERROR) {
            onWriteError(value, new TypeError('Unable to serialize persisted value'))
            writer.cancel()

            return
        }

        if (suppressJSON !== NO_WRITE) {
            if (sameJSON(serialized, suppressJSON)) {
                suppressJSON = NO_WRITE

                return
            }

            suppressJSON = NO_WRITE
        }

        if (serialized === NO_WRITE || sameJSON(serialized, lastJSON)) {
            writer.cancel()

            return
        }

        // Removing a value should take effect immediately instead of waiting
        // for the debounce window.
        if (serialized === undefined) {
            let result = writer.writeNow(value)

            lastJSON = result.json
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
            applyRemoteDelete()

            return
        }

        let remote = parseStoredValue(event.newValue, initialValue)

        if (remote.invalid) {
            safeRemoveItem(key, storage)
            applyRemoteDelete()
            writer.writeNow(fallbackValue)

            return
        }

        let remoteValue = remote.value
        let remoteJSON = toJSON(remoteValue)
        let localValue = cloneValue(getter())
        let mergedValue = mergeRemoteValue(localValue, baseValue, remoteValue)
        let mergedJSON = toJSON(mergedValue)

        baseValue = cloneValue(remoteValue)

        if (! sameJSON(mergedJSON, remoteJSON)) {
            setter(mergedValue)

            let result = writer.writeNow(mergedValue)

            lastJSON = result.json

            if (! result.ok) baseValue = cloneValue(remoteValue)
        } else {
            if (! sameJSON(toJSON(localValue), remoteJSON)) setter(remoteValue)

            lastJSON = remoteJSON
        }

        if (remote.needsWrite && sameJSON(mergedJSON, remoteJSON)) writer.writeNow(remoteValue)
    }

    function applyRemoteDelete() {
        let value = cloneValue(initialValue)
        let serialized = toJSON(value)

        baseValue = cloneValue(value)
        suppressJSON = serialized
        lastJSON = NO_WRITE

        setter(value)
    }
}

function createWriter(key, storage, onError, onWritten) {
    let timeout
    let pending = false
    let pendingValue

    let write = value => {
        let result = writeValue(key, value, storage, onError)

        if (result.ok && result.json !== undefined) onWritten(value, result.json)

        return result
    }

    return {
        schedule(value) {
            pending = true
            pendingValue = value

            clearTimeout(timeout)

            timeout = setTimeout(() => {
                timeout = undefined
                pending = false

                write(pendingValue)
                pendingValue = undefined
            }, DEBOUNCE_DELAY)
        },
        writeNow(value) {
            clearTimeout(timeout)
            timeout = undefined
            pending = false
            pendingValue = undefined

            return write(value)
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

function writeValue(key, value, storage, onError) {
    let json = serialize(value)

    if (json === WRITE_ERROR) {
        onError(value, new TypeError('Unable to serialize persisted value'))

        return { ok: false, json: NO_WRITE }
    }

    // Avoid persisting "undefined" values. JSON.stringify(undefined) returns
    // undefined, which the storage API coerces into the string "undefined".
    // On the next page load, JSON.parse("undefined") would throw and break
    // the component that initialized that persisted value.
    if (json === undefined) {
        let result = safeRemoveItem(key, storage)

        if (! result.ok) onError(value, result.error)

        return { ok: result.ok, json: undefined }
    }

    let result = safeSetItem(key, json, storage)

    if (! result.ok) onError(value, result.error)

    return { ok: result.ok, json }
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

    let normalized = normalizeStoredValue(value, initialValue)

    if (! normalized.compatible && typeof value === 'string') {
        // Some older integrations persisted a JSON string containing the
        // actual payload. If decoding one more layer produces the new shape,
        // preserve the data and rewrite it in the current format.
        try {
            let migrated = JSON.parse(value)

            normalized = normalizeStoredValue(migrated, initialValue)

            if (normalized.compatible) return {
                found: true,
                value: normalized.value,
                needsWrite: true,
            }
        } catch (e) {}
    }

    if (! normalized.compatible) {
        return {
            found: true,
            value: cloneValue(initialValue),
            needsWrite: true,
        }
    }

    return {
        found: true,
        value: normalized.value,
        needsWrite: normalized.changed,
    }
}

function normalizeStoredValue(value, initialValue) {
    // A null/undefined default is a blank slate and can accept any persisted
    // shape. This is common when the stored value is populated at runtime.
    if (initialValue === null || initialValue === undefined) {
        return { compatible: true, value, changed: false }
    }

    if (Array.isArray(initialValue)) {
        if (! Array.isArray(value)) return { compatible: false }

        return { compatible: true, value, changed: false }
    }

    if (isPlainObject(initialValue)) {
        if (! isPlainObject(value)) return { compatible: false }

        let result = {}
        let changed = false

        Object.keys(value).forEach(key => {
            result[key] = cloneValue(value[key])
        })

        Object.keys(initialValue).forEach(key => {
            if (! Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) {
                result[key] = cloneValue(initialValue[key])
                changed = true

                return
            }

            let normalized = normalizeStoredValue(value[key], initialValue[key])

            if (! normalized.compatible) {
                result[key] = cloneValue(initialValue[key])
                changed = true

                return
            }

            result[key] = normalized.value
            changed = changed || normalized.changed
        })

        return { compatible: true, value: result, changed }
    }

    if (typeof value !== typeof initialValue) return { compatible: false }

    return { compatible: true, value, changed: false }
}

function mergeRemoteValue(local, base, remote) {
    if (! isPlainObject(local) || ! isPlainObject(base) || ! isPlainObject(remote)) return remote

    let result = {}
    let keys = new Set([...Object.keys(local), ...Object.keys(base), ...Object.keys(remote)])

    keys.forEach(key => {
        let localChanged = ! sameValue(local[key], base[key])

        if (localChanged) {
            if (hasOwn(local, key)) result[key] = cloneValue(local[key])

            return
        }

        if (! hasOwn(remote, key)) return

        let localValue = local[key]
        let baseValue = base[key]
        let remoteValue = remote[key]

        if (isPlainObject(localValue) && isPlainObject(baseValue) && isPlainObject(remoteValue)) {
            result[key] = mergeRemoteValue(localValue, baseValue, remoteValue)
        } else {
            result[key] = cloneValue(remoteValue)
        }
    })

    return result
}

function sameValue(a, b) {
    if (a === b) return true
    if (a === undefined || b === undefined) return false

    let aJSON = toJSON(a)
    let bJSON = toJSON(b)

    return aJSON !== NO_WRITE && bJSON !== NO_WRITE && sameJSON(aJSON, bJSON)
}

function hasOwn(value, key) {
    return Object.prototype.hasOwnProperty.call(value, key)
}

function isPlainObject(value) {
    if (value === null || typeof value !== 'object') return false

    let prototype = Object.getPrototypeOf(value)

    return prototype === Object.prototype || prototype === null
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
        return { ok: false, value: null, error: e }
    }
}

function safeSetItem(key, value, storage) {
    try {
        if (! storage || typeof storage.setItem !== 'function') {
            return { ok: false, error: new TypeError('Storage does not support setItem') }
        }

        storage.setItem(key, value)

        return { ok: true }
    } catch (e) {
        return { ok: false, error: e }
    }
}

function safeRemoveItem(key, storage) {
    try {
        if (! storage || typeof storage.removeItem !== 'function') return { ok: true }

        storage.removeItem(key)

        return { ok: true }
    } catch (e) {
        return { ok: false, error: e }
    }
}

function reportWriteError({ key, value, storage, error, errorHandler }) {
    let detail = { key, value, storage, error }
    let target = getEventTarget()

    if (typeof errorHandler === 'function') {
        try {
            errorHandler(error, detail)
        } catch (e) {
            console.error('Alpine: persist error handler failed', e)
        }
    }

    if (target && typeof target.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
            target.dispatchEvent(new CustomEvent('alpine:persist-error', { detail }))
        } catch (e) {
            console.error('Alpine: persist error listener failed', e)
        }
    }

    console.error(`Alpine: unable to persist "${key}"`, error)
}

function serialize(value) {
    if (value === undefined) return undefined

    try {
        return JSON.stringify(value)
    } catch (e) {
        return WRITE_ERROR
    }
}

function toJSON(value) {
    let serialized = serialize(value)

    return serialized === WRITE_ERROR ? NO_WRITE : serialized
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
        if (typeof localStorage !== 'undefined' && localStorage &&
            typeof localStorage.getItem === 'function') {
            return localStorage
        }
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
