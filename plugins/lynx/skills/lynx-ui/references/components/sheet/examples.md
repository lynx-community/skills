## Examples

### Attached

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useRef } from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { TriggerButton } from '../shared/index.js'
import './index.css'

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  return (
    <view className='demo-container surface-stage lunaris-dark'>
      <view className='surface-launcher'>
        <text className='surface-title'>An anchored panel</text>
        <text className='surface-copy'>
          Pull beyond the highest stop. The panel background continues to the
          bottom edge.
        </text>
        <TriggerButton
          text='Open panel'
          onClick={() => sheetRef.current?.open()}
        />
      </view>
      <SheetRoot ref={sheetRef} snapPoints={['45%', '75%']}>
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetContent
            className='sheet-content'
            innerClassName='surface-layout'
          >
            <SheetHandle className='sheet-handle' />
            <view className='surface-body'>
              <text className='surface-title'>Room to stretch</text>
              <text className='surface-copy'>
                Drag the panel upward past its stop, then let go. The surface
                stays painted below the content while it springs back.
              </text>
              <view className='surface-controls'>
                <Button
                  className='surface-action'
                  onClick={() => sheetRef.current?.collapse()}
                >
                  <text className='surface-action-text'>45%</text>
                </Button>
                <Button
                  className='surface-action'
                  onClick={() => sheetRef.current?.expand()}
                >
                  <text className='surface-action-text'>75%</text>
                </Button>
                <Button
                  className='surface-action'
                  onClick={() => sheetRef.current?.close()}
                >
                  <text className='surface-action-text'>Close</text>
                </Button>
              </view>
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```

### AutoHeight

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useRef, useState } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetPositioner,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, SnapButton, TriggerButton } from '../shared/index.js'
import './index.css'

const fitSnapPoints = ['fit']
const fitAndPercentSnapPoints = ['fit', '80%']
const claimedGestureAngles: [number, number][] = [[-135, -45], [45, 135]]

const longText =
  'The Sheet component supports autoHeight mode, where the height is dynamically calculated based on its content. '
    .repeat(10)

function App() {
  const [size, setSize] = useState({ width: 0, height: 0 })
  const fitSheetRef = useRef<SheetRootRef>(null)
  const fitAndPercentSheetRef = useRef<SheetRootRef>(null)

  return (
    <view
      className='demo-container lunaris-dark'
      bindlayoutchange={({ detail }) => {
        const { width, height } = detail
        if (width > 0 && height > 0) {
          setSize(previous =>
            previous.width === width && previous.height === height
              ? previous
              : { width, height }
          )
        }
      }}
    >
      <text className='title-text'>Sheet Auto Height</text>

      <view className='button-group'>
        <TriggerButton
          onClick={() => fitSheetRef.current?.open()}
          text='Open Fit Sheet'
        />
        <TriggerButton
          onClick={() => fitAndPercentSheetRef.current?.open()}
          text='Open Fit + 80% Sheet'
        />
      </view>

      <SheetRoot
        ref={fitSheetRef}
        onShowChange={(show) => {
          console.log('fit show change', show)
        }}
        onOpen={() => {
          console.log('fit open change')
        }}
        onClose={() => {
          console.log('fit close change')
        }}
        snapPoints={fitSnapPoints}
        initialSnap={0}
        claimedGestureAngles={claimedGestureAngles}
        onSnapChange={(snapIndex, snapValue) => {
          console.log('fit snap change', snapIndex, snapValue)
        }}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetPositioner
            width={size.width || undefined}
            height={size.height || undefined}
          >
            <SheetContent
              className='sheet-content'
              innerClassName='sheet-inner-content fit-inner-content'
            >
              <SheetHandle className='sheet-handle' />
              <view className='control-panel'>
                <text className='header-text'>
                  Fit Sheet with Long Content
                </text>
                <text className='info-text'>snapPoints=["fit"]</text>
                <text className='info-text'>{longText}</text>
                <ActionButton
                  onClick={() => fitSheetRef.current?.close()}
                  text='Close via Ref'
                />
              </view>
            </SheetContent>
          </SheetPositioner>
        </SheetView>
      </SheetRoot>

      <SheetRoot
        ref={fitAndPercentSheetRef}
        snapPoints={fitAndPercentSnapPoints}
        initialSnap={0}
        claimedGestureAngles={claimedGestureAngles}
        onSnapChange={(snapIndex, snapValue) => {
          console.log('fit + 80% snap change', snapIndex, snapValue)
        }}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetPositioner
            width={size.width || undefined}
            height={size.height || undefined}
          >
            <SheetContent
              className='sheet-content'
              innerClassName='sheet-inner-content fit-inner-content'
            >
              <SheetHandle className='sheet-handle' />
              <view className='control-panel'>
                <text className='header-text'>
                  Fit Sheet with Percent Snap
                </text>
                <text className='info-text'>snapPoints=["fit", "80%"]</text>
                <view className='fit-actions'>
                  <SnapButton
                    onClick={() => fitAndPercentSheetRef.current?.snapTo(0)}
                    text='Snap to fit'
                  />
                  <SnapButton
                    onClick={() => fitAndPercentSheetRef.current?.snapTo(1)}
                    text='Snap to 80%'
                  />
                </view>
              </view>
            </SheetContent>
          </SheetPositioner>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)

export default App
```

### Basic

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useRef } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, TriggerButton } from '../shared/index.js'
import './index.css'

const snapPoints = ['50%']

function App() {
  const sheetRef = useRef<SheetRootRef>(null)

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Basic Sheet</text>
      <TriggerButton
        onClick={() => sheetRef.current?.open()}
        text='Open Sheet'
      />
      <SheetRoot
        ref={sheetRef}
        snapPoints={snapPoints}
        initialSnap={0}
        onOpen={() => console.log('Sheet opened')}
        onClose={() => console.log('Sheet closed')}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <SheetContent
            className='sheet-content'
            innerClassName='sheet-inner-content'
          >
            <SheetHandle className='sheet-handle' />
            <view className='control-panel'>
              <text className='header-text'>Basic Sheet</text>
              <text className='info-text'>
                Simple uncontrolled sheet. Drag or tap backdrop to dismiss.
              </text>
              <ActionButton
                onClick={() => sheetRef.current?.close()}
                text='Close'
              />
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)

export default App
```

### Controlled

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useRef, useState } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, SnapButton, TriggerButton } from '../shared/index.js'

import './index.css'

const snapPoints = ['40%', '80%']

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  // Fully controlled state - parent manages show/hide
  const [show, setShow] = useState(false)

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Controlled Sheet</text>
      <text className='subtitle-text'>
        {`show: ${String(show)}`}
      </text>
      <TriggerButton
        onClick={() => setShow(s => !s)}
        text={show ? 'Opened' : 'Open (setShow(true))'}
      />
      <SheetRoot
        ref={sheetRef}
        show={show}
        onShowChange={(newShow) => {
          console.log('onShowChange:', newShow)
          setShow(newShow)
        }}
        onOpen={() => {
          console.log('onOpen - sheet fully opened')
        }}
        onClose={() => {
          console.log('onClose - sheet fully closed')
        }}
        snapPoints={snapPoints}
        initialSnap={0}
        onSnapChange={(snapIndex, snapValue) => {
          console.log('onSnapChange:', snapIndex, snapValue)
        }}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <SheetContent
            className='sheet-content'
            innerClassName='sheet-inner-content'
            snapAnimation={{ type: 'spring', stiffness: 300, damping: 25 }}
          >
            <SheetHandle className='sheet-handle' />
            <view className='control-panel'>
              <text className='header-text'>
                Controlled Sheet
              </text>
              <text className='info-text'>
                The parent component manages the `show` state. Backdrop taps and
                gestures trigger `onShowChange`.
              </text>
              <view className='button-group'>
                <SnapButton
                  onClick={() => sheetRef.current?.snapTo(0)}
                  text='Snap to 40%'
                />
                <SnapButton
                  onClick={() => sheetRef.current?.snapTo(1)}
                  text='Snap to 80%'
                />
              </view>

              <ActionButton
                onClick={() => setShow(false)}
                text='Close (setShow(false))'
              />
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)

export default App
```

### ControlledOpen

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useRef, useState } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, TriggerButton } from '../shared/index.js'

import './index.css'

const snapPoints = ['50%', '80%']

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  // Controlled mode with initial show={true}
  const [show, setShow] = useState(true)

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Sheet Controlled Open</text>
      <text className='subtitle-text'>
        State: {show ? 'OPEN' : 'CLOSED'}
      </text>

      <TriggerButton
        onClick={() => setShow(s => !s)}
        text={show ? 'Close (setShow(false))' : 'Open (setShow(true))'}
      />

      <SheetRoot
        ref={sheetRef}
        show={show}
        onShowChange={(newShow) => {
          console.log('onShowChange:', newShow)
          setShow(newShow)
        }}
        onOpen={() => console.log('onOpen')}
        onClose={() => console.log('onClose')}
        snapPoints={snapPoints}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <SheetContent
            className='sheet-content'
            innerClassName='sheet-inner-content'
          >
            <SheetHandle className='sheet-handle' />
            <view className='control-panel'>
              <text className='header-text'>
                Controlled Open
              </text>
              <text className='info-text'>
                This sheet starts with show=true in controlled mode.
              </text>

              <ActionButton
                onClick={() => setShow(false)}
                text='Close (via state)'
              />
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)

export default App
```

### DefaultOpen

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useRef, useState } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, TriggerButton } from '../shared/index.js'

import './index.css'

const snapPoints = ['50%', '80%']

const defaultShow = true

function App() {
  const sheetRef = useRef<SheetRootRef>(null)

  // Uncontrolled example: we still mirror open state to sync other UI
  const [show, setShow] = useState(defaultShow)

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Sheet Default Open</text>

      <TriggerButton
        disabled={show}
        onClick={() => sheetRef.current?.open()}
        text={show ? 'Opened' : 'Open (via ref)'}
      />

      <SheetRoot
        ref={sheetRef}
        defaultShow={defaultShow}
        onShowChange={(newShow) => {
          console.log('onShowChange:', newShow)
          setShow(newShow)
        }}
        onOpen={() => console.log('onOpen')}
        onClose={() => console.log('onClose')}
        snapPoints={snapPoints}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <SheetContent
            className='sheet-content'
            innerClassName='sheet-inner-content'
          >
            <SheetHandle className='sheet-handle' />
            <view className='control-panel'>
              <text className='header-text'>
                Default Open
              </text>
              <text className='info-text'>
                This sheet starts with defaultShow=true in uncontrolled mode.
              </text>
              <ActionButton
                onClick={() => sheetRef.current?.close()}
                text='Close (via ref)'
              />
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)

export default App
```

### Directional

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useRef } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, TriggerButton } from '../shared/index.js'

import './index.css'

function DrawerSection(
  props: {
    title: string
    description: string
    note: string
    close: () => void
    surfaceClassName: string
    innerClassName: string
  },
) {
  const {
    title,
    description,
    note,
    close,
    surfaceClassName,
    innerClassName,
  } = props

  return (
    <SheetContent
      className={surfaceClassName}
      innerClassName={innerClassName}
    >
      <view className='drawer-panel'>
        <text className='header-text'>{title}</text>
        <text className='info-text'>{description}</text>
        <text className='info-text'>{note}</text>
        <ActionButton onClick={close} text='Close Drawer' />
      </view>
    </SheetContent>
  )
}

function App() {
  const leftDrawerRef = useRef<SheetRootRef>(null)
  const rightDrawerRef = useRef<SheetRootRef>(null)
  const startDrawerRef = useRef<SheetRootRef>(null)
  const endDrawerRef = useRef<SheetRootRef>(null)
  const rtlLeftDrawerRef = useRef<SheetRootRef>(null)
  const rtlRightDrawerRef = useRef<SheetRootRef>(null)
  const topSheetRef = useRef<SheetRootRef>(null)
  const bottomSheetRef = useRef<SheetRootRef>(null)

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Directional Sheet</text>
      <text className='subtitle-text'>
        Left and right are physical sides. Start and end are logical sides that
        can flip with enableRTL.
      </text>
      <view className='button-group'>
        <TriggerButton
          onClick={() => leftDrawerRef.current?.open()}
          text='Open Left Drawer'
        />
        <TriggerButton
          onClick={() => rightDrawerRef.current?.open()}
          text='Open Right Drawer'
        />
        <TriggerButton
          onClick={() => startDrawerRef.current?.open()}
          text='Open Start Drawer'
        />
        <TriggerButton
          onClick={() => endDrawerRef.current?.open()}
          text='Open End Drawer'
        />
        <TriggerButton
          onClick={() => rtlLeftDrawerRef.current?.open()}
          text='Open RTL Left Drawer'
        />
        <TriggerButton
          onClick={() => rtlRightDrawerRef.current?.open()}
          text='Open RTL Right Drawer'
        />
        <TriggerButton
          onClick={() => topSheetRef.current?.open()}
          text='Open Top Sheet'
        />
        <TriggerButton
          onClick={() => bottomSheetRef.current?.open()}
          text='Open Bottom Sheet'
        />
      </view>

      <SheetRoot
        ref={leftDrawerRef}
        side='left'
        snapPoints={['fit']}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <DrawerSection
            title='Left Drawer'
            description='This drawer uses side="left" with snapPoints=["fit"].'
            note='Use physical sides when the panel should stay on that edge in both LTR and RTL.'
            close={() => leftDrawerRef.current?.close()}
            surfaceClassName='drawer-content drawer-content-left'
            innerClassName='drawer-inner-content drawer-inner-content-fit'
          />
        </SheetView>
      </SheetRoot>

      <SheetRoot
        ref={rightDrawerRef}
        side='right'
        snapPoints={['72%']}
        initialSnap={0}
        rubberBand={true}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <DrawerSection
            title='Right Drawer'
            description='This drawer uses side="right" with a percentage snap point.'
            note='The 72% snap point resolves against viewport width instead of viewport height.'
            close={() => rightDrawerRef.current?.close()}
            surfaceClassName='drawer-content drawer-content-right'
            innerClassName='drawer-inner-content drawer-inner-content-percent'
          />
        </SheetView>
      </SheetRoot>

      <SheetRoot
        ref={startDrawerRef}
        side='start'
        enableRTL={true}
        snapPoints={['fit']}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <DrawerSection
            title='Start Drawer'
            description='This drawer uses side="start" with snapPoints=["fit"].'
            note='This example sets enableRTL, so start resolves to right. Disable it to make start resolve to left.'
            close={() => startDrawerRef.current?.close()}
            surfaceClassName='drawer-content drawer-content-right'
            innerClassName='drawer-inner-content drawer-inner-content-fit'
          />
        </SheetView>
      </SheetRoot>

      <SheetRoot
        ref={endDrawerRef}
        side='end'
        snapPoints={['72%']}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <DrawerSection
            title='End Drawer'
            description='This drawer uses side="end" with a percentage snap point.'
            note='Without enableRTL, end resolves to right. Turn enableRTL on to make end resolve to left.'
            close={() => endDrawerRef.current?.close()}
            surfaceClassName='drawer-content drawer-content-right'
            innerClassName='drawer-inner-content drawer-inner-content-percent'
          />
        </SheetView>
      </SheetRoot>

      <SheetRoot
        ref={rtlLeftDrawerRef}
        side='left'
        enableRTL={true}
        snapPoints={['fit']}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <DrawerSection
            title='RTL Left Drawer'
            description='This drawer uses side="left" with enableRTL.'
            note='Physical left stays left, while the Sheet viewport direction becomes RTL.'
            close={() => rtlLeftDrawerRef.current?.close()}
            surfaceClassName='drawer-content drawer-content-left'
            innerClassName='drawer-inner-content drawer-inner-content-fit'
          />
        </SheetView>
      </SheetRoot>

      <SheetRoot
        ref={rtlRightDrawerRef}
        side='right'
        enableRTL={true}
        snapPoints={['72%']}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <DrawerSection
            title='RTL Right Drawer'
            description='This drawer uses side="right" with enableRTL.'
            note='Physical right stays right, while the Sheet viewport direction becomes RTL.'
            close={() => rtlRightDrawerRef.current?.close()}
            surfaceClassName='drawer-content drawer-content-right'
            innerClassName='drawer-inner-content drawer-inner-content-percent'
          />
        </SheetView>
      </SheetRoot>

      <SheetRoot
        ref={topSheetRef}
        side='top'
        snapPoints={['fit']}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <SheetContent
            className='top-sheet-shell'
            innerClassName='top-sheet-content'
          >
            <view className='top-sheet-panel'>
              <text className='header-text'>Top Sheet</text>
              <text className='info-text'>
                This sheet uses side="top". Its fit snap point resolves from
                measured height.
              </text>
              <ActionButton
                onClick={() => topSheetRef.current?.close()}
                text='Close Top Sheet'
              />
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>

      <SheetRoot
        ref={bottomSheetRef}
        side='bottom'
        snapPoints={['fit']}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <SheetContent
            className='bottom-sheet-shell'
            innerClassName='bottom-sheet-content'
          >
            <SheetHandle className='bottom-sheet-handle' />
            <view className='bottom-sheet-panel'>
              <text className='header-text'>Bottom Sheet</text>
              <text className='info-text'>
                This sheet uses the default bottom side. Its fit snap point
                resolves from measured height.
              </text>
              <ActionButton
                onClick={() => bottomSheetRef.current?.close()}
                text='Close Bottom Sheet'
              />
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)

export default App
```

### Floating

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, runOnMainThread, useRef, useState } from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetHandle,
  SheetNestedScrollContent,
  SheetPositioner,
  SheetRoot,
  SheetView,
  useSheetSurface,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { TriggerButton } from '../shared/index.js'
import { SurfaceRows } from '../shared/SurfaceRows.js'
import './index.css'

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  const [bounded, setBounded] = useState(true)
  const [bottomGap, setBottomGap] = useState(8)
  const openingCornerRadius = bounded ? 24 : { topLeft: 24, topRight: 24 }
  const openingFrame = {
    insets: { left: 16, right: 16, bottom: bounded ? bottomGap : 0 },
    maxWidth: 664,
  }
  const surface = useSheetSurface({
    frame: openingFrame,
    cornerRadius: openingCornerRadius,
  })
  const surfaceControllerRef = surface.controllerRef

  function applySurface(nextBounded: boolean, nextGap: number) {
    'main thread'
    surfaceControllerRef.current?.setFrame({
      insets: { left: 16, right: 16, bottom: nextBounded ? nextGap : 0 },
      maxWidth: 664,
    })
    surfaceControllerRef.current?.setCornerRadius(
      nextBounded ? 24 : { topLeft: 24, topRight: 24 },
    )
  }

  return (
    <view className='demo-container surface-stage lunaris-dark'>
      <view className='surface-launcher'>
        <text className='surface-title'>A floating reading panel</text>
        <text className='surface-copy'>
          Change the bottom gap or surface coverage while keeping your place.
          Tap beside the card to dismiss it.
        </text>
        <TriggerButton
          text='Open panel'
          onClick={() => sheetRef.current?.open()}
        />
      </view>
      <SheetRoot ref={sheetRef} snapPoints={['45%', '80%']}>
        <SheetView className='sheet-viewport'>
          <SheetPositioner>
            <SheetBackdrop className='sheet-overlay' />
            <SheetNestedScrollContent
              surface={surface}
              className='sheet-content'
              innerClassName='surface-layout'
            >
              {({ scrollGesture }) => (
                <>
                  <SheetHandle className='sheet-handle' />
                  <view className='surface-body'>
                    <text className='surface-title'>
                      {bounded ? 'Floating' : 'Attached'}
                    </text>
                    <view className='surface-controls'>
                      <Button
                        className='surface-action'
                        onClick={() => {
                          const nextBounded = !bounded
                          setBounded(nextBounded)
                          runOnMainThread(applySurface)(nextBounded, bottomGap)
                        }}
                      >
                        <text className='surface-action-text'>
                          Switch coverage
                        </text>
                      </Button>
                      <Button
                        className='surface-action'
                        onClick={() => {
                          const nextGap = bottomGap === 0 ? 8 : 0
                          setBottomGap(nextGap)
                          runOnMainThread(applySurface)(bounded, nextGap)
                        }}
                      >
                        <text className='surface-action-text'>
                          {`Bottom gap: ${bottomGap}px`}
                        </text>
                      </Button>
                      <Button
                        className='surface-action'
                        onClick={() => sheetRef.current?.expand()}
                      >
                        <text className='surface-action-text'>80%</text>
                      </Button>
                    </view>
                  </view>
                  <scroll-view
                    className='surface-scroll'
                    scroll-orientation='vertical'
                    bounces={true}
                    main-thread:gesture={scrollGesture}
                  >
                    <SurfaceRows />
                  </scroll-view>
                </>
              )}
            </SheetNestedScrollContent>
          </SheetPositioner>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```

### FloatingFit

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useRef, useState } from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetBody,
  SheetContent,
  SheetHandle,
  SheetPositioner,
  SheetRoot,
  SheetView,
  useSheetSurface,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { TriggerButton } from '../shared/index.js'
import './index.css'

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  const [details, setDetails] = useState(false)
  const surface = useSheetSurface({
    cornerRadius: 24,
    frame: {
      insets: { left: 16, right: 16, bottom: 8 },
      maxWidth: 480,
    },
  })
  return (
    <view className='demo-container surface-stage lunaris-dark'>
      <view className='surface-launcher'>
        <text className='surface-title'>Just enough room</text>
        <text className='surface-copy'>
          A floating panel that fits its text inside a simulated right safe
          area.
        </text>
        <TriggerButton
          text='Review delivery'
          onClick={() => sheetRef.current?.open()}
        />
      </view>
      <SheetRoot defaultShow ref={sheetRef} snapPoints={['fit', '100%']}>
        <SheetView className='sheet-viewport'>
          <SheetPositioner>
            <SheetBackdrop className='sheet-overlay' />
            <SheetContent
              surface={surface}
              className='sheet-content'
              innerClassName='surface-layout'
            >
              <SheetHandle className='sheet-handle' />
              <SheetBody
                className='surface-body'
                viewportInsets={{ top: 64, right: 72 }}
              >
                <text className='surface-title'>Delivery tomorrow</text>
                <text className='surface-copy'>
                  Your order will arrive between 9am and 6pm.
                </text>
                {details && (
                  <text className='surface-copy'>
                    We will send a notification when your delivery is nearby.
                    You can leave instructions for the courier before it
                    arrives.
                  </text>
                )}
                <view className='surface-controls'>
                  <Button
                    className='surface-action'
                    onClick={() => sheetRef.current?.expand()}
                  >
                    <text className='surface-action-text'>Expand</text>
                  </Button>
                  <Button
                    className='surface-action'
                    onClick={() => sheetRef.current?.collapse()}
                  >
                    <text className='surface-action-text'>Fit</text>
                  </Button>
                  <Button
                    className='surface-action'
                    onClick={() => setDetails(value => !value)}
                  >
                    <text className='surface-action-text'>
                      {details ? 'Less detail' : 'More detail'}
                    </text>
                  </Button>
                  <Button
                    className='surface-action'
                    onClick={() => sheetRef.current?.close()}
                  >
                    <text className='surface-action-text'>Done</text>
                  </Button>
                </view>
              </SheetBody>
            </SheetContent>
          </SheetPositioner>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```

### Foldable

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useMainThreadRef, useRef, useState } from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetBody,
  SheetHandle,
  SheetNestedScrollContent,
  SheetPositioner,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef, SheetViewportInsets } from '@lynx-js/lynx-ui'
import type { MainThread } from '@lynx-js/types'

import {
  foldableSnapPoints,
  useFoldableAppearance,
  useFoldablePreviewLayout,
} from '../shared/foldable.js'
import { SurfaceRows } from '../shared/SurfaceRows.js'
import '../shared/foldable.css'

type RightInsetTarget = 'sheet' | 'content' | 'close'

const strategyLabels: Record<RightInsetTarget, string> = {
  sheet: 'Inset the sheet',
  content: 'Inset the content',
  close: 'Inset the close button',
}
const allStrategies: RightInsetTarget[] = ['sheet', 'content', 'close']

function App() {
  const { layout, updateSize, toggleLayout } = useFoldablePreviewLayout()
  return (
    <view
      className='demo-container article-stage lunaris-dark'
      bindlayoutchange={({ detail }) => updateSize(detail)}
    >
      {layout && <ArticleSheet layout={layout} onToggleLayout={toggleLayout} />}
    </view>
  )
}

function ArticleSheet({ layout, onToggleLayout }: {
  layout: NonNullable<ReturnType<typeof useFoldablePreviewLayout>['layout']>
  onToggleLayout: () => void
}) {
  const { pane, safeArea, wide } = layout
  const sheetRef = useRef<SheetRootRef>(null)
  const [show, setShow] = useState(false)
  const [rightInsetTarget, setRightInsetTarget] = useState<RightInsetTarget>(
    'content',
  )
  const sheetRightInset = rightInsetTarget === 'sheet' ? safeArea.right ?? 0 : 0
  const closeRightInset = rightInsetTarget === 'close' ? safeArea.right ?? 0 : 0
  const paneWidth = pane.width - sheetRightInset
  const bodyInsets: SheetViewportInsets = {
    top: safeArea.top,
    bottom: safeArea.bottom,
    right: rightInsetTarget === 'content' ? safeArea.right : undefined,
  }
  const { surface, onSnapStart, onPresenceChange, stopAppearance } =
    useFoldableAppearance(wide)
  const closeSlotMTRef = useMainThreadRef<MainThread.Element | null>(null)

  function attachCloseSlotMT(element: MainThread.Element | null) {
    'main thread'
    closeSlotMTRef.current = element
  }

  function onToolbarLayoutMT(event: MainThread.LayoutChangeEvent) {
    'main thread'
    const { width } = event.detail ?? event.params
    // The toolbar spans the panel in close-button-only mode.
    const rightGap = Math.max(0, (paneWidth - width) / 2)
    const extraRight = Math.max(0, closeRightInset - rightGap)
    closeSlotMTRef.current?.setStyleProperties({
      'margin-right': `${extraRight}px`,
    })
  }

  function openArticle(target: RightInsetTarget) {
    setRightInsetTarget(target)
    setShow(true)
  }

  return (
    <>
      <view className='article-launcher-area'>
        <view className='article-launcher'>
          <text className='surface-title'>Sample article</text>
          <view className='surface-controls'>
            {allStrategies.map(target => (
              <Button
                key={target}
                className='surface-action'
                onClick={() => openArticle(target)}
              >
                <text className='surface-action-text'>
                  {strategyLabels[target]}
                </text>
              </Button>
            ))}
          </view>
        </view>
      </view>
      <SheetRoot
        ref={sheetRef}
        show={show}
        onShowChange={setShow}
        snapPoints={foldableSnapPoints}
        main-thread:onSnapStart={onSnapStart}
        main-thread:onPresenceChange={onPresenceChange}
        main-thread:onDragStart={stopAppearance}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetPositioner
            width={paneWidth}
            height={pane.height}
            insets={{ left: pane.left, top: pane.top }}
          >
            <SheetNestedScrollContent
              surface={surface}
              className='article-sheet'
              innerClassName='surface-layout'
            >
              {({ scrollGesture }) => (
                <>
                  <SheetHandle className='sheet-handle' />
                  <SheetBody
                    className='article-body'
                    viewportInsets={bodyInsets}
                  >
                    <view
                      className='article-toolbar'
                      main-thread:bindlayoutchange={rightInsetTarget === 'close'
                        ? onToolbarLayoutMT
                        : undefined}
                    >
                      <view className='article-heading'>
                        <text className='article-title'>
                          {wide ? 'Unfolded' : 'Folded'} layout
                        </text>
                        <view main-thread:ref={attachCloseSlotMT}>
                          <Button
                            className='surface-action'
                            onClick={() => setShow(false)}
                          >
                            <text className='surface-action-text'>Close</text>
                          </Button>
                        </view>
                      </view>
                      <view className='surface-controls'>
                        <Button
                          className='surface-action'
                          onClick={onToggleLayout}
                        >
                          <text className='surface-action-text'>
                            {wide ? 'Fold' : 'Unfold'}
                          </text>
                        </Button>
                        <Button
                          className='surface-action'
                          onClick={() => sheetRef.current?.collapse()}
                        >
                          <text className='surface-action-text'>60%</text>
                        </Button>
                        <Button
                          className='surface-action'
                          onClick={() => sheetRef.current?.expand()}
                        >
                          <text className='surface-action-text'>
                            Fullscreen
                          </text>
                        </Button>
                      </view>
                    </view>
                    <scroll-view
                      className='surface-scroll'
                      scroll-orientation='vertical'
                      main-thread:gesture={scrollGesture}
                    >
                      <SurfaceRows />
                    </scroll-view>
                  </SheetBody>
                </>
              )}
            </SheetNestedScrollContent>
          </SheetPositioner>
          {safeArea.right !== undefined && (
            <view
              className='article-safe-area'
              style={{ width: `${safeArea.right}px` }}
              event-through={true}
            />
          )}
        </SheetView>
      </SheetRoot>
    </>
  )
}

root.render(<App />)
export default App
```

### FoldableInsetCloseButton

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useMainThreadRef, useRef, useState } from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetBody,
  SheetHandle,
  SheetNestedScrollContent,
  SheetPositioner,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'
import type { MainThread } from '@lynx-js/types'

import {
  foldableSnapPoints,
  useFoldableAppearance,
  useFoldablePreviewLayout,
} from '../shared/foldable.js'
import { SurfaceRows } from '../shared/SurfaceRows.js'
import { TriggerButton } from '../shared/TriggerButton/index.js'
import '../shared/foldable.css'

function App() {
  const { layout, updateSize, toggleLayout } = useFoldablePreviewLayout()
  return (
    <view
      className='demo-container article-stage lunaris-dark'
      bindlayoutchange={({ detail }) => updateSize(detail)}
    >
      {layout && <ArticleSheet layout={layout} onToggleLayout={toggleLayout} />}
    </view>
  )
}

function ArticleSheet({ layout, onToggleLayout }: {
  layout: NonNullable<ReturnType<typeof useFoldablePreviewLayout>['layout']>
  onToggleLayout: () => void
}) {
  const { pane, safeArea, wide } = layout
  const sheetRef = useRef<SheetRootRef>(null)
  const [show, setShow] = useState(false)
  const rightInset = safeArea.right ?? 0
  // Keep the right inset out of the panel and body geometry.
  const paneWidth = pane.width
  const bodyInsets = { top: safeArea.top, bottom: safeArea.bottom }
  const { surface, onSnapStart, onPresenceChange, stopAppearance } =
    useFoldableAppearance(wide)
  const closeSlotMTRef = useMainThreadRef<MainThread.Element | null>(null)

  function attachCloseSlotMT(element: MainThread.Element | null) {
    'main thread'
    closeSlotMTRef.current = element
  }

  function onToolbarLayoutMT(event: MainThread.LayoutChangeEvent) {
    'main thread'
    const { width } = event.detail ?? event.params
    // The toolbar spans the panel in close-button-only mode.
    const rightGap = Math.max(0, (paneWidth - width) / 2)
    const extraRight = Math.max(0, rightInset - rightGap)
    closeSlotMTRef.current?.setStyleProperties({
      'margin-right': `${extraRight}px`,
    })
  }

  return (
    <>
      <view className='article-launcher-area'>
        <TriggerButton text='Open sheet' onClick={() => setShow(true)} />
      </view>
      <SheetRoot
        ref={sheetRef}
        show={show}
        onShowChange={setShow}
        snapPoints={foldableSnapPoints}
        main-thread:onSnapStart={onSnapStart}
        main-thread:onPresenceChange={onPresenceChange}
        main-thread:onDragStart={stopAppearance}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetPositioner
            width={paneWidth}
            height={pane.height}
            insets={{ left: pane.left, top: pane.top }}
          >
            <SheetNestedScrollContent
              surface={surface}
              className='article-sheet'
              innerClassName='surface-layout'
            >
              {({ scrollGesture }) => (
                <>
                  <SheetHandle className='sheet-handle' />
                  <SheetBody
                    className='article-body'
                    viewportInsets={bodyInsets}
                  >
                    <view
                      className='article-toolbar'
                      main-thread:bindlayoutchange={onToolbarLayoutMT}
                    >
                      <view className='article-heading'>
                        <text className='article-title'>
                          {wide ? 'Unfolded' : 'Folded'} layout
                        </text>
                        <view main-thread:ref={attachCloseSlotMT}>
                          <Button
                            className='surface-action'
                            onClick={() => setShow(false)}
                          >
                            <text className='surface-action-text'>Close</text>
                          </Button>
                        </view>
                      </view>
                      <view className='surface-controls'>
                        <Button
                          className='surface-action'
                          onClick={onToggleLayout}
                        >
                          <text className='surface-action-text'>
                            {wide ? 'Fold' : 'Unfold'}
                          </text>
                        </Button>
                        <Button
                          className='surface-action'
                          onClick={() => sheetRef.current?.collapse()}
                        >
                          <text className='surface-action-text'>60%</text>
                        </Button>
                        <Button
                          className='surface-action'
                          onClick={() => sheetRef.current?.expand()}
                        >
                          <text className='surface-action-text'>
                            Fullscreen
                          </text>
                        </Button>
                      </view>
                    </view>
                    <scroll-view
                      className='surface-scroll'
                      scroll-orientation='vertical'
                      main-thread:gesture={scrollGesture}
                    >
                      <SurfaceRows />
                    </scroll-view>
                  </SheetBody>
                </>
              )}
            </SheetNestedScrollContent>
          </SheetPositioner>
          {safeArea.right !== undefined && (
            <view
              className='article-safe-area'
              style={{ width: `${safeArea.right}px` }}
              event-through={true}
            />
          )}
        </SheetView>
      </SheetRoot>
    </>
  )
}

root.render(<App />)
export default App
```

### FoldableInsetContent

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useRef, useState } from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetBody,
  SheetHandle,
  SheetNestedScrollContent,
  SheetPositioner,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import {
  foldableSnapPoints,
  useFoldableAppearance,
  useFoldablePreviewLayout,
} from '../shared/foldable.js'
import { SurfaceRows } from '../shared/SurfaceRows.js'
import { TriggerButton } from '../shared/TriggerButton/index.js'
import '../shared/foldable.css'

function App() {
  const { layout, updateSize, toggleLayout } = useFoldablePreviewLayout()
  return (
    <view
      className='demo-container article-stage lunaris-dark'
      bindlayoutchange={({ detail }) => updateSize(detail)}
    >
      {layout && <ArticleSheet layout={layout} onToggleLayout={toggleLayout} />}
    </view>
  )
}

function ArticleSheet({ layout, onToggleLayout }: {
  layout: NonNullable<ReturnType<typeof useFoldablePreviewLayout>['layout']>
  onToggleLayout: () => void
}) {
  const { pane, safeArea, wide } = layout
  const sheetRef = useRef<SheetRootRef>(null)
  const [show, setShow] = useState(false)
  // Let the panel fill the pane and keep its content inside the host insets.
  const paneWidth = pane.width
  const bodyInsets = safeArea
  const { surface, onSnapStart, onPresenceChange, stopAppearance } =
    useFoldableAppearance(wide)

  return (
    <>
      <view className='article-launcher-area'>
        <TriggerButton text='Open sheet' onClick={() => setShow(true)} />
      </view>
      <SheetRoot
        ref={sheetRef}
        show={show}
        onShowChange={setShow}
        snapPoints={foldableSnapPoints}
        main-thread:onSnapStart={onSnapStart}
        main-thread:onPresenceChange={onPresenceChange}
        main-thread:onDragStart={stopAppearance}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetPositioner
            width={paneWidth}
            height={pane.height}
            insets={{ left: pane.left, top: pane.top }}
          >
            <SheetNestedScrollContent
              surface={surface}
              className='article-sheet'
              innerClassName='surface-layout'
            >
              {({ scrollGesture }) => (
                <>
                  <SheetHandle className='sheet-handle' />
                  <SheetBody
                    className='article-body'
                    viewportInsets={bodyInsets}
                  >
                    <view className='article-toolbar'>
                      <view className='article-heading'>
                        <text className='article-title'>
                          {wide ? 'Unfolded' : 'Folded'} layout
                        </text>
                        <view>
                          <Button
                            className='surface-action'
                            onClick={() => setShow(false)}
                          >
                            <text className='surface-action-text'>Close</text>
                          </Button>
                        </view>
                      </view>
                      <view className='surface-controls'>
                        <Button
                          className='surface-action'
                          onClick={onToggleLayout}
                        >
                          <text className='surface-action-text'>
                            {wide ? 'Fold' : 'Unfold'}
                          </text>
                        </Button>
                        <Button
                          className='surface-action'
                          onClick={() => sheetRef.current?.collapse()}
                        >
                          <text className='surface-action-text'>60%</text>
                        </Button>
                        <Button
                          className='surface-action'
                          onClick={() => sheetRef.current?.expand()}
                        >
                          <text className='surface-action-text'>
                            Fullscreen
                          </text>
                        </Button>
                      </view>
                    </view>
                    <scroll-view
                      className='surface-scroll'
                      scroll-orientation='vertical'
                      main-thread:gesture={scrollGesture}
                    >
                      <SurfaceRows />
                    </scroll-view>
                  </SheetBody>
                </>
              )}
            </SheetNestedScrollContent>
          </SheetPositioner>
          {safeArea.right !== undefined && (
            <view
              className='article-safe-area'
              style={{ width: `${safeArea.right}px` }}
              event-through={true}
            />
          )}
        </SheetView>
      </SheetRoot>
    </>
  )
}

root.render(<App />)
export default App
```

### FoldableInsetSheet

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useRef, useState } from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetBody,
  SheetHandle,
  SheetNestedScrollContent,
  SheetPositioner,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import {
  foldableSnapPoints,
  useFoldableAppearance,
  useFoldablePreviewLayout,
} from '../shared/foldable.js'
import { SurfaceRows } from '../shared/SurfaceRows.js'
import { TriggerButton } from '../shared/TriggerButton/index.js'
import '../shared/foldable.css'

function App() {
  const { layout, updateSize, toggleLayout } = useFoldablePreviewLayout()
  return (
    <view
      className='demo-container article-stage lunaris-dark'
      bindlayoutchange={({ detail }) => updateSize(detail)}
    >
      {layout && <ArticleSheet layout={layout} onToggleLayout={toggleLayout} />}
    </view>
  )
}

function ArticleSheet({ layout, onToggleLayout }: {
  layout: NonNullable<ReturnType<typeof useFoldablePreviewLayout>['layout']>
  onToggleLayout: () => void
}) {
  const { pane, safeArea, wide } = layout
  const sheetRef = useRef<SheetRootRef>(null)
  const [show, setShow] = useState(false)
  const rightInset = safeArea.right ?? 0
  // Reserve the host's right inset outside the entire panel.
  const paneWidth = pane.width - rightInset
  const bodyInsets = { top: safeArea.top, bottom: safeArea.bottom }
  const { surface, onSnapStart, onPresenceChange, stopAppearance } =
    useFoldableAppearance(wide)

  return (
    <>
      <view className='article-launcher-area'>
        <TriggerButton text='Open sheet' onClick={() => setShow(true)} />
      </view>
      <SheetRoot
        ref={sheetRef}
        show={show}
        onShowChange={setShow}
        snapPoints={foldableSnapPoints}
        main-thread:onSnapStart={onSnapStart}
        main-thread:onPresenceChange={onPresenceChange}
        main-thread:onDragStart={stopAppearance}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetPositioner
            width={paneWidth}
            height={pane.height}
            insets={{ left: pane.left, top: pane.top }}
          >
            <SheetNestedScrollContent
              surface={surface}
              className='article-sheet'
              innerClassName='surface-layout'
            >
              {({ scrollGesture }) => (
                <>
                  <SheetHandle className='sheet-handle' />
                  <SheetBody
                    className='article-body'
                    viewportInsets={bodyInsets}
                  >
                    <view className='article-toolbar'>
                      <view className='article-heading'>
                        <text className='article-title'>
                          {wide ? 'Unfolded' : 'Folded'} layout
                        </text>
                        <view>
                          <Button
                            className='surface-action'
                            onClick={() => setShow(false)}
                          >
                            <text className='surface-action-text'>Close</text>
                          </Button>
                        </view>
                      </view>
                      <view className='surface-controls'>
                        <Button
                          className='surface-action'
                          onClick={onToggleLayout}
                        >
                          <text className='surface-action-text'>
                            {wide ? 'Fold' : 'Unfold'}
                          </text>
                        </Button>
                        <Button
                          className='surface-action'
                          onClick={() => sheetRef.current?.collapse()}
                        >
                          <text className='surface-action-text'>60%</text>
                        </Button>
                        <Button
                          className='surface-action'
                          onClick={() => sheetRef.current?.expand()}
                        >
                          <text className='surface-action-text'>
                            Fullscreen
                          </text>
                        </Button>
                      </view>
                    </view>
                    <scroll-view
                      className='surface-scroll'
                      scroll-orientation='vertical'
                      main-thread:gesture={scrollGesture}
                    >
                      <SurfaceRows />
                    </scroll-view>
                  </SheetBody>
                </>
              )}
            </SheetNestedScrollContent>
          </SheetPositioner>
          {safeArea.right !== undefined && (
            <view
              className='article-safe-area'
              style={{ width: `${safeArea.right}px` }}
              event-through={true}
            />
          )}
        </SheetView>
      </SheetRoot>
    </>
  )
}

root.render(<App />)
export default App
```

### GestureComposite

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useRef } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetHandle,
  SheetNestedScrollContent,
  SheetRoot,
  SheetView,
  useSheetScrollGesture,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { SnapButton, TriggerButton } from '../shared/index.js'
import './index.css'

const categories = ['Overview', 'Activity', 'Insights', 'Settings']

function HorizontalCategories() {
  return (
    <scroll-view
      className='category-strip'
      scroll-orientation='horizontal'
      bounces={true}
    >
      <view className='category-row'>
        {categories.map((category) => (
          <view className='category-card' key={category}>
            <text className='category-text'>{category}</text>
          </view>
        ))}
      </view>
    </scroll-view>
  )
}

function FoldLikeContent() {
  const verticalGesture = useSheetScrollGesture()

  return (
    <scroll-view
      className='fold-like-content'
      scroll-orientation='vertical'
      bounces={true}
      main-thread:gesture={verticalGesture}
    >
      <view className='fold-toolbar'>
        <text className='fold-toolbar-title'>Primary vertical owner</text>
        <text className='fold-toolbar-copy'>
          This native scroll-view coordinates vertical scrolling with the Sheet.
        </text>
      </view>
      <HorizontalCategories />
      {Array.from(
        { length: 16 },
        (_, index) => (
          <view className='feed-row' key={index}>
            <text className='feed-title'>{`Feed row ${index + 1}`}</text>
            <text className='feed-copy'>
              Vertical content remains the owner.
            </text>
          </view>
        ),
      )}
    </scroll-view>
  )
}

function App() {
  const sheetRef = useRef<SheetRootRef>(null)

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Gesture Sheet + Composed Content</text>
      <text className='subtitle-text'>
        Handle drag, vertical handoff, and horizontal scrolling stay separate.
      </text>
      <TriggerButton
        onClick={() => sheetRef.current?.open()}
        text='Open composed Sheet'
      />

      <SheetRoot ref={sheetRef} snapPoints={['45%', '90%']} initialSnap={0}>
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetNestedScrollContent
            className='sheet-content'
            innerClassName='composite-layout'
          >
            <SheetHandle className='composite-handle'>
              <view className='sheet-handle' />
              <text className='handle-label'>Drag handle</text>
            </SheetHandle>
            <view className='gesture-controls'>
              <SnapButton
                text='45%'
                onClick={() => sheetRef.current?.collapse()}
              />
              <SnapButton
                text='90%'
                onClick={() => sheetRef.current?.expand()}
              />
            </view>
            <FoldLikeContent />
          </SheetNestedScrollContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```

### GestureFixedFooter

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useRef, useState } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetFooter,
  SheetHandle,
  SheetNestedScrollContent,
  SheetRoot,
  SheetView,
  useSheetScrollGesture,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, SnapButton, TriggerButton } from '../shared/index.js'
import './index.css'

const paymentMethods = Array.from(
  { length: 12 },
  (_, index) => `Payment method ${index + 1}`,
)

function PaymentMethodList({ footerHeight }: { footerHeight: number }) {
  const gesture = useSheetScrollGesture()

  return (
    <scroll-view
      className='payment-methods'
      style={footerHeight > 0
        ? { marginBottom: `${footerHeight}px` }
        : undefined}
      scroll-orientation='vertical'
      bounces={true}
      event-through={false}
      main-thread:gesture={gesture}
    >
      {paymentMethods.map((method, index) => (
        <view className='payment-method' key={method}>
          <view className='payment-icon' />
          <view className='payment-copy'>
            <text className='payment-title'>{method}</text>
            <text className='payment-detail'>•••• {1000 + index}</text>
          </view>
        </view>
      ))}
    </scroll-view>
  )
}

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  const [footerHeight, setFooterHeight] = useState(0)

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Gesture Sheet + Fixed Footer</text>
      <text className='subtitle-text'>
        Fixed actions follow the sheet through snapping and dismissal.
      </text>
      <TriggerButton
        onClick={() => sheetRef.current?.open()}
        text='Choose a payment method'
      />

      <SheetRoot ref={sheetRef} snapPoints={['55%', '90%']} initialSnap={0}>
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetNestedScrollContent
            className='sheet-content payment-sheet'
            innerClassName='payment-layout'
          >
            <SheetHandle className='sheet-handle payment-handle' />
            <view className='payment-heading'>
              <text className='payment-heading-title'>Payment methods</text>
              <text className='payment-heading-copy'>
                Only this middle region scrolls.
              </text>
            </view>
            <view className='gesture-controls payment-controls'>
              <SnapButton
                text='55%'
                onClick={() => sheetRef.current?.collapse()}
              />
              <SnapButton
                text='90%'
                onClick={() => sheetRef.current?.expand()}
              />
            </view>
            <PaymentMethodList footerHeight={footerHeight} />
            <SheetFooter
              className='fixed-actions'
              onHeightChange={setFooterHeight}
            >
              <ActionButton
                onClick={() => sheetRef.current?.close()}
                text='Continue'
              />
            </SheetFooter>
          </SheetNestedScrollContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```

### GestureList

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useRef } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetHandle,
  SheetNestedScrollContent,
  SheetRoot,
  SheetView,
  useSheetScrollGesture,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { SnapButton, TriggerButton } from '../shared/index.js'
import './index.css'

function NestedList() {
  const gesture = useSheetScrollGesture()
  return (
    <list
      className='nested-list'
      scroll-orientation='vertical'
      list-type='single'
      span-count={1}
      bounces={true}
      main-thread:gesture={gesture}
    >
      {Array.from(
        { length: 30 },
        (_, index) => (
          <list-item item-key={`item-${index}`} key={index}>
            <view className='list-item'>
              <text className='list-item-text'>{`List item ${index + 1}`}</text>
            </view>
          </list-item>
        ),
      )}
    </list>
  )
}

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Gesture Sheet + List</text>
      <text className='subtitle-text'>
        The shared gesture expands the Sheet fully before the List scrolls.
      </text>
      <TriggerButton
        onClick={() => sheetRef.current?.open()}
        text='Open Sheet'
      />
      <SheetRoot
        ref={sheetRef}
        snapPoints={['35%', '65%', '90%']}
        initialSnap={0}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetNestedScrollContent
            className='sheet-content'
            innerClassName='gesture-sheet-inner'
          >
            <SheetHandle className='sheet-handle' />
            <view className='example-description'>
              <text className='example-label'>Natural handoff</text>
              <text className='example-copy'>
                Up: Sheet then List · Down: List then Sheet
              </text>
            </view>
            <view className='gesture-controls'>
              <SnapButton
                text='35%'
                onClick={() => sheetRef.current?.collapse()}
              />
              <SnapButton
                text='90%'
                onClick={() => sheetRef.current?.expand()}
              />
            </view>
            <NestedList />
          </SheetNestedScrollContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```

### GestureScrollView

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useRef } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetHandle,
  SheetNestedScrollContent,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { SnapButton, TriggerButton } from '../shared/index.js'
import './index.css'

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Gesture Sheet + ScrollView</text>
      <text className='subtitle-text'>
        Drag once: the Sheet expands first, then the ScrollView continues
        without lifting your finger.
      </text>
      <TriggerButton
        onClick={() => sheetRef.current?.open()}
        text='Open Sheet'
      />
      <SheetRoot ref={sheetRef} snapPoints={['45%', '90%']} initialSnap={0}>
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetNestedScrollContent
            className='sheet-content'
            innerClassName='gesture-sheet-inner'
          >
            {({ scrollGesture }) => (
              <>
                <SheetHandle className='sheet-handle' />
                <view className='example-description'>
                  <text className='example-label'>Default handoff</text>
                  <text className='example-copy'>
                    Sheet expands fully, then content scrolls in the same drag
                  </text>
                </view>
                <view className='gesture-controls'>
                  <SnapButton
                    text='45%'
                    onClick={() => sheetRef.current?.collapse()}
                  />
                  <SnapButton
                    text='90%'
                    onClick={() => sheetRef.current?.expand()}
                  />
                </view>
                <scroll-view
                  className='nested-scroll'
                  scroll-orientation='vertical'
                  bounces={true}
                  main-thread:gesture={scrollGesture}
                >
                  {Array.from({ length: 20 }, (_, index) => (
                    <view
                      className='nested-item'
                      key={index}
                    >
                      <text className='nested-item-text'>
                        {`ScrollView item ${index + 1}`}
                      </text>
                    </view>
                  ))}
                </scroll-view>
              </>
            )}
          </SheetNestedScrollContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```

### Imperative

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useRef } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, SnapButton, TriggerButton } from '../shared/index.js'

import './index.css'

const snapPoints = ['40%', '60%', '90%']

function App() {
  const sheetRef = useRef<SheetRootRef>(null)

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Imperative Sheet</text>

      <TriggerButton
        text='Open Sheet (via ref)'
        onClick={() => sheetRef.current?.open()}
      />

      <SheetRoot
        ref={sheetRef}
        onShowChange={(show) => {
          console.log('show change', show)
        }}
        onOpen={() => {
          console.log('open change')
        }}
        onClose={() => {
          console.log('close change')
        }}
        snapPoints={snapPoints}
        initialSnap={0}
        onSnapChange={(snapIndex, snapValue) => {
          console.log(snapIndex, snapValue)
        }}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <SheetContent
            className='sheet-content'
            innerClassName='sheet-inner-content'
            snapAnimation={{ type: 'spring', stiffness: 300, damping: 20 }}
          >
            <SheetHandle className='sheet-handle' />
            <view className='control-panel'>
              <text className='header-text'>
                Imperative Methods
              </text>

              <view className='button-group'>
                <SnapButton
                  text='40%'
                  onClick={() => sheetRef.current?.snapTo(0)}
                />
                <SnapButton
                  text='60%'
                  onClick={() => sheetRef.current?.snapTo(1)}
                />
                <SnapButton
                  text='90%'
                  onClick={() => sheetRef.current?.snapTo(2)}
                />
                <SnapButton
                  text='Expand (Max)'
                  onClick={() => sheetRef.current?.expand()}
                />
                <SnapButton
                  text='Collapse (Min)'
                  onClick={() => sheetRef.current?.collapse()}
                />
              </view>

              <ActionButton
                text='Close'
                onClick={() => sheetRef.current?.close()}
              />
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)

export default App
```

### InternalTest

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useRef, useState } from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, SnapButton } from '../shared/index.js'

import './index.css'

const snapPoints = ['25%', '50%', '75%']

/**
 * Internal Testing Example
 *
 * This example is designed to test various edge cases and state transitions:
 * 1. Rapid open/close calls
 * 2. Drag resurrection (drag during close animation)
 * 3. Controlled vs uncontrolled mode switching
 * 4. Multiple snap points
 * 5. Callbacks timing
 */
function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  const [logs, setLogs] = useState<string[]>([])
  const [controlled, setControlled] = useState(false)
  const [show, setShow] = useState(false)

  const log = (msg: string) => {
    const time = new Date().toLocaleTimeString()
    console.log(`[${time}] ${msg}`)
    setLogs(prev => [`[${time}] ${msg}`, ...prev.slice(0, 9)])
  }

  // Test: Rapid open/close
  const testRapidOpenClose = () => {
    log('TEST: Rapid open/close')
    sheetRef.current?.open()
    setTimeout(() => sheetRef.current?.close(), 100)
    setTimeout(() => sheetRef.current?.open(), 200)
    setTimeout(() => sheetRef.current?.close(), 300)
    setTimeout(() => sheetRef.current?.open(), 400)
  }

  // Test: Double open
  const testDoubleOpen = () => {
    log('TEST: Double open (should ignore second)')
    sheetRef.current?.open()
    setTimeout(() => sheetRef.current?.open(), 50)
  }

  // Test: Double close
  const testDoubleClose = () => {
    log('TEST: Double close (should ignore second)')
    sheetRef.current?.close()
    setTimeout(() => sheetRef.current?.close(), 50)
  }

  // Test: Snap during entry
  const testSnapDuringEntry = () => {
    log('TEST: snapTo during entry animation')
    sheetRef.current?.open()
    setTimeout(() => sheetRef.current?.snapTo(2), 100)
  }

  // Test: Close during entry
  const testCloseDuringEntry = () => {
    log('TEST: close during entry animation')
    sheetRef.current?.open()
    setTimeout(() => sheetRef.current?.close(), 150)
  }

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Internal Testing</text>

      <view className='mode-toggle'>
        <text className='mode-text'>
          Mode: {controlled ? 'CONTROLLED' : 'UNCONTROLLED'}
        </text>
        <view
          className='toggle-button'
          bindtap={() => setControlled(c => !c)}
        >
          <text className='toggle-text'>Toggle Mode</text>
        </view>
      </view>

      <view className='button-row'>
        <Button
          className='small-button'
          onClick={() => {
            if (controlled) {
              setShow(true)
            } else {
              sheetRef.current?.open()
            }
          }}
        >
          <text className='small-button-text'>Open</text>
        </Button>
        <Button
          className='small-button'
          onClick={() => {
            if (controlled) {
              setShow(false)
            } else {
              sheetRef.current?.close()
            }
          }}
        >
          <text className='small-button-text'>Close</text>
        </Button>
      </view>

      <text className='section-title'>Edge Case Tests</text>

      <view className='button-row'>
        <Button className='test-button' onClick={testRapidOpenClose}>
          <text className='test-button-text'>Rapid Open/Close</text>
        </Button>
        <Button className='test-button' onClick={testDoubleOpen}>
          <text className='test-button-text'>Double Open</text>
        </Button>
      </view>

      <view className='button-row'>
        <Button className='test-button' onClick={testDoubleClose}>
          <text className='test-button-text'>Double Close</text>
        </Button>
        <Button className='test-button' onClick={testSnapDuringEntry}>
          <text className='test-button-text'>Snap During Entry</text>
        </Button>
      </view>

      <view className='button-row'>
        <Button className='test-button' onClick={testCloseDuringEntry}>
          <text className='test-button-text'>Close During Entry</text>
        </Button>
      </view>

      <text className='section-title'>Event Log</text>
      <view className='log-container'>
        {logs.map((logEntry, i) => (
          <text key={i} className='log-entry'>{logEntry}</text>
        ))}
      </view>

      <SheetRoot
        ref={sheetRef}
        show={controlled ? show : undefined}
        onShowChange={(newShow) => {
          log(`onShowChange: ${newShow}`)
          if (controlled) {
            setShow(newShow)
          }
        }}
        onOpen={() => log('onOpen')}
        onClose={() => log('onClose')}
        snapPoints={snapPoints}
        initialSnap={1}
        onSnapChange={(index, value) => {
          log(`onSnapChange: index=${index} value=${Math.round(value)}`)
        }}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' clickToClose={true} />
          <SheetContent
            className='sheet-content'
            innerClassName='sheet-inner-content'
            snapAnimation={{ type: 'spring', stiffness: 300, damping: 25 }}
          >
            <SheetHandle className='sheet-handle' />
            <view className='control-panel'>
              <text className='header-text'>Test Sheet</text>
              <text className='info-text'>
                Try dragging during close animation to test resurrection. Also
                test rapid snap point changes.
              </text>

              <view className='button-group'>
                <SnapButton
                  text='25%'
                  onClick={() => sheetRef.current?.snapTo(0)}
                />
                <SnapButton
                  text='50%'
                  onClick={() => sheetRef.current?.snapTo(1)}
                />
                <SnapButton
                  text='75%'
                  onClick={() => sheetRef.current?.snapTo(2)}
                />
                <SnapButton
                  text='Expand'
                  onClick={() => sheetRef.current?.expand()}
                />
                <SnapButton
                  text='Collapse'
                  onClick={() => sheetRef.current?.collapse()}
                />
              </view>

              <ActionButton
                text='Close Sheet'
                onClick={() => {
                  if (controlled) {
                    setShow(false)
                  } else {
                    sheetRef.current?.close()
                  }
                }}
              />
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)

export default App
```

### Positioner

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useRef, useState } from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetBody,
  SheetContent,
  SheetHandle,
  SheetNestedScrollContent,
  SheetPositioner,
  SheetRoot,
  SheetView,
  useSheetSurface,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef, SheetSide } from '@lynx-js/lynx-ui'

import './index.css'

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  const [compact, setCompact] = useState(false)
  const [side, setSide] = useState<SheetSide>('bottom')
  const [nested, setNested] = useState(false)
  const [show, setShow] = useState(false)
  const [snapIndex, setSnapIndex] = useState(0)
  const [host, setHost] = useState({ width: 0, height: 0 })
  const left = 24
  const [controlsHeight, setControlsHeight] = useState(0)
  const top = controlsHeight + 8
  const availableWidth = Math.max(0, host.width - 2 * left)
  const width = Math.round(
    Math.min(compact ? 220 : 300, availableWidth * (compact ? 0.72 : 1)),
  )
  const height = Math.max(
    0,
    Math.min(
      compact ? 320 : 480,
      (host.height - top - 8) * (compact ? 0.73 : 1),
    ),
  )
  const hasPane = width > 0 && height > 0
  const snapValue = (side === 'top' || side === 'bottom' ? height : width)
    * (snapIndex === 0 ? 0.5 : 0.85)
  const sides: SheetSide[] = ['bottom', 'top', 'left', 'right', 'start', 'end']
  const surface = useSheetSurface({ frame: { insets: { bottom: 8 } } })

  return (
    <view
      className='demo-container lunaris-dark'
      bindlayoutchange={({ detail }) => {
        const width = Math.round(detail.width)
        const height = Math.round(detail.height)
        setHost(previous =>
          previous.width === width && previous.height === height
            ? previous
            : { width, height }
        )
      }}
    >
      <view
        className='controls'
        bindlayoutchange={({ detail }) =>
          setControlsHeight(Math.ceil(detail.height))}
      >
        <text className='size'>{`${width} × ${height}`}</text>
        <text className='caption'>
          {show && hasPane ? `Snap: ${Math.round(snapValue)} px` : 'Local pane'}
        </text>
        <view className='actions'>
          <Button
            className='action'
            disabled={!hasPane}
            onClick={() => {
              setSnapIndex(0)
              setShow(true)
            }}
          >
            <text className='action-label'>Open</text>
          </Button>
          <Button
            className='action'
            onClick={() => setCompact(value => !value)}
          >
            <text className='action-label'>Resize</text>
          </Button>
          <Button
            className='action'
            disabled={show}
            onClick={() =>
              setSide(value =>
                sides[(sides.indexOf(value) + 1) % sides.length]
              )}
          >
            <text className='action-label'>{side}</text>
          </Button>
          <Button
            className='action'
            disabled={show}
            onClick={() => setNested(value => !value)}
          >
            <text className='action-label'>{nested ? 'Scroll' : 'Touch'}</text>
          </Button>
        </view>
      </view>
      <view
        className='pane'
        user-interaction-enabled={false}
        style={{
          left: `${left}px`,
          top: `${top}px`,
          width: `${width}px`,
          height: `${height}px`,
        }}
      >
        <text className='pane-label'>Host pane</text>
      </view>

      {hasPane && (
        <SheetRoot
          ref={sheetRef}
          show={show}
          onShowChange={setShow}
          side={side}
          enableRTL={side === 'start' || side === 'end'}
          snapPoints={['50%', '85%']}
          onSnapChange={setSnapIndex}
        >
          <SheetView
            style={{ top: '0px', left: '0px', width: '100%', height: '100%' }}
          >
            <SheetPositioner
              width={width}
              height={height}
              insets={{ left, top }}
            >
              <SheetBackdrop className='backdrop' />
              {nested
                ? (
                  <SheetNestedScrollContent
                    className='surface'
                    surface={surface}
                    innerStyle={{ display: 'flex', flexDirection: 'column' }}
                  >
                    {({ scrollGesture }) => (
                      <>
                        <SheetHandle className='handle' />
                        <SheetBody
                          viewportInsets={{ top: 64, left: 32, right: 32 }}
                        >
                          <scroll-view
                            className='scroll'
                            scroll-orientation={side === 'top'
                                || side === 'bottom'
                              ? 'vertical'
                              : 'horizontal'}
                            main-thread:gesture={scrollGesture}
                            bounces={true}
                          >
                            {Array.from(
                              { length: 16 },
                              (_, index) => (
                                <view className='row' key={index}>
                                  <text className='row-label'>
                                    {`Item ${index + 1}`}
                                  </text>
                                </view>
                              ),
                            )}
                          </scroll-view>
                        </SheetBody>
                      </>
                    )}
                  </SheetNestedScrollContent>
                )
                : (
                  <SheetContent
                    className='surface'
                    surface={surface}
                  >
                    <SheetHandle className='handle' />
                    <view className='panel'>
                      <text className='panel-label'>Local snap points</text>
                      <Button
                        className='action'
                        onClick={() => sheetRef.current?.expand()}
                      >
                        <text className='action-label'>Expand to 85%</text>
                      </Button>
                      <Button
                        className='action'
                        onClick={() => setCompact(value => !value)}
                      >
                        <text className='action-label'>Resize pane</text>
                      </Button>
                      <Button className='action' onClick={() => setShow(false)}>
                        <text className='action-label'>Close</text>
                      </Button>
                    </view>
                  </SheetContent>
                )}
            </SheetPositioner>
          </SheetView>
        </SheetRoot>
      )}
    </view>
  )
}

root.render(<App />)
export default App
```

### SafeArea

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  root,
  runOnMainThread,
  useEffect,
  useMainThreadRef,
  useRef,
  useState,
} from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetBody,
  SheetHandle,
  SheetNestedScrollContent,
  SheetPositioner,
  SheetRoot,
  SheetView,
  useSheetSurface,
} from '@lynx-js/lynx-ui'
import type {
  SheetPresenceState,
  SheetRootRef,
  SheetSurfaceFrame,
} from '@lynx-js/lynx-ui'
import {
  animate,
  useMotionValueRef,
  useMotionValueRefEvent,
} from '@lynx-js/motion/mini'

import { SurfaceRows } from '../shared/SurfaceRows.js'
import './index.css'

// These fixed viewport boundaries stay unchanged as the panel moves and widens.
const viewportInsets = { top: 64, right: 84 }
const FLOATING_FRAME: SheetSurfaceFrame = {
  insets: { bottom: 8 },
  width: '50%',
  maxWidth: 664,
}

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  const surface = useSheetSurface({ frame: FLOATING_FRAME, cornerRadius: 24 })
  const surfaceControllerRef = surface.controllerRef
  const [show, setShow] = useState(false)
  const progress = useMotionValueRef(0)
  const fullscreenTarget = useMainThreadRef(false)
  const presence = useMainThreadRef<SheetPresenceState>('exited')
  const pendingReopenReset = useMainThreadRef(false)

  function applyAppearance(value: number, animating = false) {
    'main thread'
    const surface = surfaceControllerRef.current
    if (!surface) return
    const amount = Math.max(0, Math.min(1, value))
    const radius = 24 * (1 - amount)
    if (!animating && (amount === 0 || amount === 1)) {
      surface.setFrame(
        amount === 1 ? { insets: { bottom: 0 } } : FLOATING_FRAME,
      )
      surface.setCornerRadius(radius)
    } else {
      const { width: viewportWidth } = surface.getViewportSize()
      const startWidth = Math.min(664, viewportWidth * 0.5)
      surface.setFrame(
        {
          insets: { bottom: 8 * (1 - amount) },
          width: startWidth + (viewportWidth - startWidth) * amount,
        },
        animating ? { animating: true } : undefined,
      )
      surface.setCornerRadius(radius)
    }
  }

  useMotionValueRefEvent(progress, 'change', value => {
    'main thread'
    applyAppearance(value, progress.current.isAnimating())
  })

  function resetAppearance() {
    'main thread'
    pendingReopenReset.current = false
    fullscreenTarget.current = false
    progress.current.jump(0)
    applyAppearance(0)
  }

  function stopAppearance() {
    'main thread'
    pendingReopenReset.current = false
    progress.current.stop()
  }

  function onPresenceChange(state: SheetPresenceState) {
    'main thread'
    const previous = presence.current
    presence.current = state
    if (state === 'exiting' || state === 'exited') {
      stopAppearance()
      return
    }
    if (state !== 'entering') return
    progress.current.stop()

    if (previous === 'exiting' && typeof requestAnimationFrame === 'function') {
      // A drag that interrupts closing emits entering immediately before onDragStart.
      pendingReopenReset.current = true
      requestAnimationFrame(() => {
        'main thread'
        if (pendingReopenReset.current) resetAppearance()
      })
    } else {
      resetAppearance()
    }
  }

  function onSnapStart(_index: number, value: number, animated: boolean) {
    'main thread'
    pendingReopenReset.current = false
    const fullscreenHeight =
      surfaceControllerRef.current?.getViewportSize().height ?? 0
    const nextFullscreen = fullscreenHeight > 0 && value >= fullscreenHeight
    const target = nextFullscreen ? 1 : 0
    if (
      fullscreenTarget.current === nextFullscreen
      && (progress.current.isAnimating() || progress.current.get() === target)
    ) return
    fullscreenTarget.current = nextFullscreen
    progress.current.stop()
    if (animated) {
      animate(progress.current, target, {
        type: 'spring',
        stiffness: 260,
        damping: 28,
        onComplete: () => {
          'main thread'
          applyAppearance(target)
        },
      })
    } else {
      progress.current.jump(target)
      applyAppearance(target)
    }
  }

  useEffect(() => () => {
    runOnMainThread(stopAppearance)()
  }, [])

  return (
    <view className='demo-container luna-light'>
      <view className='launcher'>
        <text className='title'>Room for the content</text>
        <text className='description'>
          Drag up, then release: the panel widens while content stays inside the
          top and right guides.
        </text>
        <Button
          className='action'
          onClick={() => {
            setShow(true)
          }}
        >
          <text className='action-label'>Open reader</text>
        </Button>
      </view>
      <SheetRoot
        ref={sheetRef}
        show={show}
        onShowChange={setShow}
        snapPoints={['45%', '100%']}
        main-thread:onPresenceChange={onPresenceChange}
        main-thread:onDragStart={stopAppearance}
        main-thread:onSnapStart={onSnapStart}
      >
        <SheetView className='sheet-viewport'>
          <SheetPositioner>
            <SheetBackdrop className='sheet-backdrop' />
            <SheetNestedScrollContent
              surface={surface}
              className='sheet-surface'
              innerClassName='sheet-layout'
            >
              {({ scrollGesture }) => (
                <>
                  <SheetHandle className='handle'>
                    <view id='safe-area-grabber' className='grabber' />
                  </SheetHandle>
                  <SheetBody
                    className='sheet-body'
                    viewportInsets={viewportInsets}
                  >
                    <view id='safe-area-header' className='header'>
                      <text className='reader-title'>Reader</text>
                      <Button className='action' onClick={() => setShow(false)}>
                        <text className='action-label'>Close</text>
                      </Button>
                    </view>
                    <view className='controls'>
                      <Button
                        className='action'
                        onClick={() => sheetRef.current?.collapse()}
                      >
                        <text className='action-label'>45%</text>
                      </Button>
                      <Button
                        className='action'
                        onClick={() => sheetRef.current?.expand()}
                      >
                        <text className='action-label'>Fullscreen</text>
                      </Button>
                    </view>
                    <scroll-view
                      id='safe-area-scroll'
                      className='reader-scroll'
                      scroll-orientation='vertical'
                      main-thread:gesture={scrollGesture}
                      bounces={true}
                      event-through={false}
                    >
                      <SurfaceRows />
                    </scroll-view>
                  </SheetBody>
                </>
              )}
            </SheetNestedScrollContent>
            <view
              id='safe-area-guide'
              className='inset-guide'
              style={{
                top: `${viewportInsets.top}px`,
                right: `${viewportInsets.right}px`,
                bottom: 0,
                left: 0,
              }}
              native-interaction-enabled={false}
              user-interaction-enabled={false}
            />
          </SheetPositioner>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```

### SurfaceRef

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  root,
  runOnMainThread,
  useEffect,
  useMainThreadRef,
  useRef,
  useState,
} from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetPositioner,
  SheetRoot,
  SheetView,
  screenHeight,
  screenWidth,
  useSheetSurface,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'
import {
  animate,
  useMotionValueRef,
  useMotionValueRefEvent,
} from '@lynx-js/motion/mini'

import { TriggerButton } from '../shared/index.js'
import './index.css'

const FLOATING_FRAME = {
  insets: { left: 24, right: 24 },
  maxWidth: 664,
}

function App() {
  const sheet = useRef<SheetRootRef>(null)
  const surface = useSheetSurface({ frame: FLOATING_FRAME })
  const surfaceController = surface.controllerRef
  const [viewport, setViewport] = useState({
    width: screenWidth,
    height: screenHeight,
  })
  const fullscreenHeight = viewport.height
  const progress = useMotionValueRef(0)
  const target = useMainThreadRef({ value: 0, animated: false })

  useMotionValueRefEvent(progress, 'change', value => {
    'main thread'
    const surface = surfaceController.current
    if (!surface) return
    const { width: viewportWidth } = surface.getViewportSize()
    const startWidth = Math.min(Math.max(0, viewportWidth - 48), 664)
    const amount = Math.max(0, Math.min(1, value))
    surface.setFrame({
      width: startWidth + (viewportWidth - startWidth) * amount,
    })
  })

  function resetWidth() {
    'main thread'
    target.current = { value: 0, animated: false }
    progress.current.jump(0)
    surfaceController.current?.setFrame(FLOATING_FRAME)
  }

  function onDragStart() {
    'main thread'
    progress.current.stop()
  }

  function onSnapStart(_index: number, size: number, animated: boolean) {
    'main thread'
    const next = size >= fullscreenHeight ? 1 : 0
    const previous = target.current
    if (
      previous.value === next
      && previous.animated === animated
      && (progress.current.isAnimating() || progress.current.get() === next)
    ) {
      return
    }
    target.current = { value: next, animated }
    progress.current.stop()
    if (animated) {
      animate(progress.current, next, {
        type: 'spring',
        stiffness: 260,
        damping: 28,
      })
    } else {
      progress.current.jump(next)
    }
  }

  useEffect(() => () => {
    runOnMainThread(() => {
      'main thread'
      progress.current?.stop()
    })()
  }, [])

  return (
    <view
      className='demo-container surface-stage lunaris-dark'
      bindlayoutchange={event =>
        setViewport({ width: event.detail.width, height: event.detail.height })}
    >
      <view className='surface-launcher'>
        <text className='surface-title'>A custom width spring</text>
        <TriggerButton
          text='Open panel'
          onClick={() => {
            runOnMainThread(resetWidth)()
            sheet.current?.open()
          }}
        />
      </view>
      <SheetRoot
        ref={sheet}
        snapPoints={['45%', '100%']}
        screenWidth={viewport.width}
        screenHeight={fullscreenHeight}
        main-thread:onDragStart={onDragStart}
        main-thread:onSnapStart={onSnapStart}
      >
        <SheetView className='sheet-viewport'>
          <SheetPositioner>
            <SheetBackdrop className='sheet-overlay' />
            <SheetContent
              surface={surface}
              className='sheet-content'
              innerClassName='surface-layout'
            >
              <SheetHandle className='sheet-handle' />
              <view className='surface-body'>
                <view className='surface-controls'>
                  <Button
                    className='surface-action'
                    onClick={() => sheet.current?.collapse()}
                  >
                    <text className='surface-action-text'>Collapse</text>
                  </Button>
                  <Button
                    className='surface-action'
                    onClick={() => sheet.current?.expand()}
                  >
                    <text className='surface-action-text'>Fullscreen</text>
                  </Button>
                  <Button
                    className='surface-action'
                    onClick={() => sheet.current?.close()}
                  >
                    <text className='surface-action-text'>Close</text>
                  </Button>
                </view>
                <text className='surface-copy'>
                  The panel widens around its center. Text wraps as the width
                  changes.
                </text>
              </view>
            </SheetContent>
          </SheetPositioner>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```

### Tablet

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.
import { root, useRef } from '@lynx-js/react'

import {
  SheetBackdrop,
  SheetContent,
  SheetHandle,
  SheetRoot,
  SheetView,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { ActionButton, TriggerButton } from '../shared/index.js'

import './index.css'

const snapPoints = ['fit']
const claimedGestureAngles: [number, number][] = [[-135, -45], [45, 135]]

const longText =
  'This example demonstrates a tablet-friendly Sheet layout. The content is constrained with a max-width so it stays readable on larger screens. '
    .repeat(10)

function App() {
  const sheetRef = useRef<SheetRootRef>(null)

  return (
    <view className='demo-container lunaris-dark'>
      <text className='title-text'>Sheet Tablet</text>
      <TriggerButton
        onClick={() => sheetRef.current?.open()}
        text='Open Sheet (via ref)'
      />

      <SheetRoot
        ref={sheetRef}
        onShowChange={(show) => {
          console.log('show change', show)
        }}
        onOpen={() => {
          console.log('open change')
        }}
        onClose={() => {
          console.log('close change')
        }}
        snapPoints={snapPoints}
        initialSnap={0}
        claimedGestureAngles={claimedGestureAngles}
        onSnapChange={(snapIndex, snapValue) => {
          console.log(snapIndex, snapValue)
        }}
      >
        <SheetView className='sheet-viewport'>
          <SheetBackdrop className='sheet-overlay' />
          <SheetContent
            className='sheet-content'
            innerClassName='sheet-inner-content'
          >
            <SheetHandle className='sheet-handle' />
            <view className='control-panel'>
              <text className='header-text'>Sheet with Long Content</text>
              <text className='info-text'>{longText}</text>
              <ActionButton
                onClick={() => sheetRef.current?.close()}
                text='Close via Ref'
              />
            </view>
          </SheetContent>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)

export default App
```

### Transition

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import {
  root,
  runOnBackground,
  runOnMainThread,
  useEffect,
  useMainThreadRef,
  useRef,
  useState,
} from '@lynx-js/react'

import {
  Button,
  SheetBackdrop,
  SheetHandle,
  SheetNestedScrollContent,
  SheetPositioner,
  SheetRoot,
  SheetView,
  screenHeight,
  useSheetSurface,
} from '@lynx-js/lynx-ui'
import type { SheetRootRef } from '@lynx-js/lynx-ui'

import { TriggerButton } from '../shared/index.js'
import { SurfaceRows } from '../shared/SurfaceRows.js'
import './index.css'

const FLOATING_FRAME = {
  insets: { left: 24, right: 24, bottom: 8 },
  maxWidth: 664,
}

function App() {
  const sheetRef = useRef<SheetRootRef>(null)
  const surface = useSheetSurface({ frame: FLOATING_FRAME, cornerRadius: 24 })
  const surfaceControllerRef = surface.controllerRef
  const [panel, setPanel] = useState({ fullscreen: false, animated: false })
  const panelTarget = useMainThreadRef({ fullscreen: false, animated: false })
  const [fullscreenHeight, setFullscreenHeight] = useState(screenHeight)

  function applyPanelSurface(fullscreen: boolean) {
    'main thread'
    surfaceControllerRef.current?.setFrame(
      fullscreen
        ? { insets: { bottom: 0 } }
        : FLOATING_FRAME,
    )
    surfaceControllerRef.current?.setCornerRadius(fullscreen ? 0 : 24)
  }

  function updatePanel(fullscreen: boolean, animated: boolean) {
    setPanel({ fullscreen, animated })
  }

  function resetPanelTarget() {
    'main thread'
    panelTarget.current = { fullscreen: false, animated: false }
    applyPanelSurface(false)
  }

  function onSnapStart(_index: number, value: number, animated: boolean) {
    'main thread'
    // Fullscreen is a product policy, not the index of the largest snap point.
    const fullscreen = value >= fullscreenHeight
    const previous = panelTarget.current
    if (previous.fullscreen === fullscreen && previous.animated === animated) {
      return
    }
    panelTarget.current = { fullscreen, animated }
    runOnBackground(updatePanel)(fullscreen, animated)
  }

  useEffect(() => {
    runOnMainThread(applyPanelSurface)(panel.fullscreen)
  }, [panel])

  return (
    <view
      className='demo-container surface-stage lunaris-dark'
      bindlayoutchange={event => {
        if (event.detail.height > 0) setFullscreenHeight(event.detail.height)
      }}
    >
      <view className='surface-launcher'>
        <text className='surface-title'>Room to read</text>
        <text className='surface-copy'>
          Release at fullscreen to widen the panel. Text keeps its natural size.
        </text>
        <TriggerButton
          text='Open reader'
          onClick={() => {
            runOnMainThread(resetPanelTarget)()
            setPanel({ fullscreen: false, animated: false })
            sheetRef.current?.open()
          }}
        />
      </view>
      <SheetRoot
        ref={sheetRef}
        screenHeight={fullscreenHeight}
        snapPoints={['45%', '70%', '100%']}
        main-thread:onSnapStart={onSnapStart}
      >
        <SheetView className='sheet-viewport'>
          <SheetPositioner>
            <SheetBackdrop className='sheet-overlay' />
            <SheetNestedScrollContent
              surface={surface}
              className='sheet-content'
              innerClassName='surface-layout'
              style={{
                // This CSS transition has its own clock; it does not follow the snap spring.
                transition: panel.animated
                  ? 'width 280ms ease-out, left 280ms ease-out'
                  : 'none',
              }}
            >
              {({ scrollGesture }) => (
                <>
                  <SheetHandle className='sheet-handle' />
                  <view className='surface-body'>
                    <view className='surface-controls'>
                      <Button
                        className='surface-action'
                        onClick={() => sheetRef.current?.collapse()}
                      >
                        <text className='surface-action-text'>45%</text>
                      </Button>
                      <Button
                        className='surface-action'
                        onClick={() => sheetRef.current?.snapTo(1)}
                      >
                        <text className='surface-action-text'>70%</text>
                      </Button>
                      <Button
                        className='surface-action'
                        onClick={() => sheetRef.current?.expand()}
                      >
                        <text className='surface-action-text'>Fullscreen</text>
                      </Button>
                      <Button
                        className='surface-action'
                        onClick={() =>
                          sheetRef.current?.expand({ animate: false })}
                      >
                        <text className='surface-action-text'>
                          Instant fullscreen
                        </text>
                      </Button>
                      <Button
                        className='surface-action'
                        onClick={() => sheetRef.current?.close()}
                      >
                        <text className='surface-action-text'>Close</text>
                      </Button>
                    </view>
                  </view>
                  <scroll-view
                    className='surface-scroll'
                    scroll-orientation='vertical'
                    bounces={true}
                    main-thread:gesture={scrollGesture}
                  >
                    <SurfaceRows />
                  </scroll-view>
                </>
              )}
            </SheetNestedScrollContent>
          </SheetPositioner>
        </SheetView>
      </SheetRoot>
    </view>
  )
}

root.render(<App />)
export default App
```
