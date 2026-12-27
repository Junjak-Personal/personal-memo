/**
 * Nuxt/Nitro 가 응답 직전에 붙이는 `x-powered-by: Nuxt` 헤더를 제거한다.
 */
export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('beforeResponse', (event) => {
    event.node.res.removeHeader('x-powered-by')
  })
})
