// The practice clinic: pick a day, confirm, done. Nothing leaves the page and nothing is stored.
const $ = (id) => document.getElementById(id), days = [...document.querySelectorAll('.day')], tooth = $('tooth')
let at = 0, booked = 0
const seat = (i) => days[i].offsetLeft + (days[i].offsetWidth - tooth.getBoundingClientRect().width) / 2
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
function sit(i, hop) {
  const from = seat(at), to = seat(i); at = i
  tooth.style.marginLeft = '0'; tooth.style.left = to + 'px'
  days.forEach((d, k) => d.setAttribute('aria-pressed', String(k === i)))
  $('when').textContent = `${days[i].dataset.day}, ${days[i].dataset.hour}`
  if (!hop || calm || from === to || document.hidden) return // in a tab nobody looks at, movement stands still halfway
  const dx = from - to
  tooth.animate([
    { transform: `translate(${dx}px,0)` }, { transform: `translate(${dx}px,6px) scale(1.12,.84)`, offset: .14 },
    { transform: `translate(${dx / 2}px,-90px) rotate(${dx < 0 ? 12 : -12}deg)`, offset: .5, easing: 'ease-in' },
    { transform: 'translate(0,5px) scale(1.14,.82)', offset: .8 }, { transform: 'translate(0,-8px) scale(.96,1.05)', offset: .9 }, { transform: 'none' },
  ], { duration: 820, easing: 'ease-out' })
}
function pick(i) { if (i === at) return; sit(i, true); $('done').hidden = true; $('ok').hidden = i === booked }
days.forEach((d, i) => d.addEventListener('click', () => pick(i)))
$('ok').addEventListener('click', () => { booked = at; $('ok').hidden = true; $('done').lastElementChild.textContent = `Moved to ${days[at].dataset.day}`; $('done').hidden = false })
$('again').addEventListener('click', () => { booked = 0; $('ok').hidden = true; $('done').hidden = true; sit(0, true) })
addEventListener('resize', () => sit(at))
sit(0)
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('ask').textContent); $('copy').textContent = 'Copied' } catch { getSelection().selectAllChildren($('ask')) }
  setTimeout(() => { $('copy').textContent = 'Copy' }, 1600)
})
