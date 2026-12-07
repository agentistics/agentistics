// Image/video files imported by the web bundle resolve to their URL.
declare module '*.webp' {
  const url: string
  export default url
}
declare module '*.mp4' {
  const url: string
  export default url
}
