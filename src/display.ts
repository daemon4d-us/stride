import {
  CreateStartUpPageContainer,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'

// Screen layout from the Figma mockups (576×288):
//   header  small dim line at the top          "8:42 · Mail · 1 of 3"
//   main    the one thing to read, full bright  "Sarah: needs the deck by Friday"
//   sub     optional line right under main      "to Sarah · 8:43"
//   hint    dim gesture hint at the bottom      "tap: reply · swipe: next"
// The glasses have a single font size, so hierarchy comes from brightness and position.
export interface View {
  header: string
  main: string
  sub?: string
  /** Sub line at full brightness (the listening level meter) instead of dim. */
  subBright?: boolean
  hint?: string
  /** Draw a border around main (the reply draft). */
  boxed?: boolean
}

const DIM = 2
const BRIGHT = 4
const X = 16
const W = 544

const ID = { header: 1, main: 2, sub: 3, hint: 4 } as const

function text(
  name: keyof typeof ID,
  y: number,
  height: number,
  content: string,
  textColor: number,
  extra: Partial<TextContainerProperty> = {},
) {
  return new TextContainerProperty({
    xPosition: X,
    yPosition: y,
    width: W,
    height,
    borderWidth: 0,
    borderColor: 5,
    paddingLength: 0,
    containerID: ID[name],
    containerName: name,
    content: content || ' ',
    textColor,
    isEventCapture: 0,
    ...extra,
  })
}

// The draft box hugs its text. Estimated, since the glasses wrap text themselves:
// about 44 characters per line inside the box, 28 px per line, plus padding.
function boxHeight(content: string) {
  const lines = content.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 44)), 0)
  return Math.min(176, lines * 28 + 28)
}

function containers(view: View) {
  const hasSub = view.sub !== undefined
  const list = [
    text('header', 12, 32, view.header, DIM),
    // main is the single event-capture container: it receives taps and swipes.
    text('main', 56, hasSub ? 36 : view.boxed ? boxHeight(view.main) : 176, view.main, BRIGHT, {
      isEventCapture: 1,
      ...(view.boxed ? { borderWidth: 1, borderColor: 13, borderRadius: 6, paddingLength: 12 } : {}),
    }),
    text('hint', 244, 32, view.hint ?? '', DIM),
  ]
  if (hasSub) list.push(text('sub', 96, 36, view.sub ?? '', view.subBright ? BRIGHT : DIM))
  return list
}

// Containers can't be restyled in place, so a change of layout needs a page rebuild.
function layoutOf(view: View) {
  return `${view.boxed ? `box${boxHeight(view.main)}` : 'plain'}|${view.sub === undefined ? 'nosub' : view.subBright ? 'bright' : 'dim'}`
}

export class Display {
  private current: View | null = null

  constructor(private bridge: EvenAppBridge) {}

  async start(view: View) {
    const list = containers(view)
    const result = await this.bridge.createStartUpPageContainer(
      new CreateStartUpPageContainer({ containerTotalNum: list.length, textObject: list }),
    )
    // The startup page can only be created once per app launch; after a WebView reload it
    // already exists, so replace it instead.
    if (result !== StartUpPageCreateResult.success) {
      await this.bridge.rebuildPageContainer(
        new RebuildPageContainer({ containerTotalNum: list.length, textObject: list }),
      )
    }
    this.current = view
  }

  show(view: View) {
    const prev = this.current
    this.current = view
    if (!prev || layoutOf(prev) !== layoutOf(view)) {
      const list = containers(view)
      this.bridge.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum: list.length, textObject: list }))
      return
    }
    // Same layout: send only the lines that changed.
    for (const name of ['header', 'main', 'sub', 'hint'] as const) {
      const next = view[name] ?? ''
      if (next === (prev[name] ?? '')) continue
      if (name === 'sub' && view.sub === undefined) continue
      this.bridge.textContainerUpgrade(
        new TextContainerUpgrade({ containerID: ID[name], containerName: name, content: next || ' ' }),
      )
    }
  }
}
