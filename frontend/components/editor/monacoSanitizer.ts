import createDOMPurify from 'dompurify'

// Monaco installs and removes hooks per render. Keep its hooks isolated.
export default createDOMPurify(globalThis.window)
