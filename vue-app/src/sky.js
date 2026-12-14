// Keep both parts mounted. Switching panes must preserve draft, options and scroll.
function bindSkyJump() {
  const jump = document.getElementById('skyJump')
  const stage = document.querySelector('.content-stage')
  const gallery = document.getElementById('imageHistorySection')
  const inGallery = () => gallery.getBoundingClientRect().top < stage.getBoundingClientRect().top + Math.min(200,stage.clientHeight * .4)
  const update = () => {
    if (!jump.offsetWidth) return
    const back = inGallery()
    if (jump.dataset.back === String(back)) return
    jump.dataset.back = String(back)
    jump.textContent = back ? '创作' : '记录'
    jump.setAttribute('aria-label',back ? '返回创作' : '查看记录')
  }
  jump.addEventListener('click', () => {
    stage.scrollTop = inGallery() ? 0 : stage.scrollTop + gallery.getBoundingClientRect().top - stage.getBoundingClientRect().top - 8
    update()
  })
  stage.addEventListener('scroll', update, {passive:true})
  const observer = new ResizeObserver(update)
  for (const el of [stage, gallery, jump]) observer.observe(el)
  update()
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',bindSkyJump,{once:true})
else queueMicrotask(bindSkyJump)
