// Twitter shares pick up opengraph-image by default, but Twitter has its own
// crawler that prefers a route-named twitter-image when present. Re-exporting
// the OG generator keeps the two surfaces identical, eliminates a copy-paste
// drift class of bug, and Twitter caches it at the edge identically.
export { default, runtime, alt, size, contentType } from './opengraph-image'
