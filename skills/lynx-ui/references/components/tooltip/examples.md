## Examples

### Basic

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useState } from '@lynx-js/react'

import {
  Button,
  TooltipArrow,
  TooltipContent,
  TooltipPositioner,
  TooltipRoot,
  TooltipTrigger,
} from '@lynx-js/lynx-ui'

import '../shared/base.css'

function App() {
  const [show, setShow] = useState(true)

  return (
    <view className='demo-container lunaris-dark luna-gradient-rose'>
      <view className='demo-canvas'>
        <text className='title'>Profile visibility</text>
        <TooltipRoot show={show}>
          <TooltipTrigger className='tooltip-trigger'>
            <Button className='action' onClick={() => setShow(value => !value)}>
              <text className='action-label'>Who can see this?</text>
            </Button>
            <TooltipPositioner
              placement='bottom'
              placementOffset={8}
            >
              <TooltipContent className='tooltip-content'>
                <text className='tooltip-text'>Only you can see this.</text>
                <TooltipArrow size={{ width: 14, height: 7 }}>
                  <view className='tooltip-arrow' />
                </TooltipArrow>
              </TooltipContent>
            </TooltipPositioner>
          </TooltipTrigger>
        </TooltipRoot>
      </view>
    </view>
  )
}

root.render(<App />)

export default App
```

### Collision

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useState } from '@lynx-js/react'

import {
  Button,
  TooltipArrow,
  TooltipContent,
  TooltipPositioner,
  TooltipRoot,
  TooltipTrigger,
} from '@lynx-js/lynx-ui'

import '../shared/base.css'
import './index.css'

const examples = [
  { id: 'shift', label: 'Shift on', autoAdjust: 'shift' },
  { id: 'default', label: 'Shift off', autoAdjust: undefined },
] as const

function App() {
  const [selected, setSelected] = useState('shift')

  return (
    <view className='demo-container lunaris-dark luna-gradient-rose'>
      <view className='demo-canvas edge-canvas'>
        {examples.map(({ id, label, autoAdjust }) => (
          <TooltipRoot key={id} show={selected === id}>
            <TooltipTrigger className='tooltip-trigger'>
              <Button
                className='action'
                onClick={() =>
                  setSelected(id)}
              >
                <text className='action-label'>{label}</text>
              </Button>
              <TooltipPositioner
                placement='bottom'
                placementOffset={8}
                autoAdjust={autoAdjust}
              >
                <TooltipContent className='tooltip-content edge-tooltip'>
                  <text className='tooltip-text'>
                    Your file is available offline.
                  </text>
                  <TooltipArrow offset={10} size={{ width: 14, height: 7 }}>
                    <view className='tooltip-arrow' />
                  </TooltipArrow>
                </TooltipContent>
              </TooltipPositioner>
            </TooltipTrigger>
          </TooltipRoot>
        ))}
      </view>
    </view>
  )
}

root.render(<App />)

export default App
```

### Motion

```tsx
// Copyright 2026 The Lynx Authors. All rights reserved.
// Licensed under the Apache License Version 2.0 that can be found in the
// LICENSE file in the root directory of this source tree.

import { root, useState } from '@lynx-js/react'

import {
  Button,
  TooltipArrow,
  TooltipMotionContent,
  TooltipPositioner,
  TooltipRoot,
  TooltipTrigger,
} from '@lynx-js/lynx-ui'

import '../shared/base.css'

function App() {
  const [show, setShow] = useState(true)

  return (
    <view className='demo-container lunaris-dark luna-gradient-rose'>
      <view className='demo-canvas'>
        <text className='title'>Version history</text>
        <TooltipRoot show={show}>
          <TooltipTrigger className='tooltip-trigger'>
            <Button className='action' onClick={() => setShow(value => !value)}>
              <text className='action-label'>
                {show ? 'Hide hint' : 'Show hint'}
              </text>
            </Button>
            <TooltipPositioner
              placement='bottom'
              placementOffset={8}
            >
              <TooltipMotionContent
                className='tooltip-content'
                motion={{
                  initial: { opacity: 0, scale: 0.8 },
                  open: {
                    opacity: 1,
                    scale: 1,
                    transition: { type: 'spring', stiffness: 500, damping: 28 },
                  },
                  close: {
                    opacity: 0,
                    scale: 0.8,
                    transition: {
                      type: 'tween',
                      duration: 0.2,
                      ease: 'easeIn',
                    },
                  },
                }}
              >
                <text className='tooltip-text'>
                  Changes are saved for 30 days.
                </text>
                <TooltipArrow size={{ width: 14, height: 7 }}>
                  <view className='tooltip-arrow' />
                </TooltipArrow>
              </TooltipMotionContent>
            </TooltipPositioner>
          </TooltipTrigger>
        </TooltipRoot>
      </view>
    </view>
  )
}

root.render(<App />)

export default App
```
