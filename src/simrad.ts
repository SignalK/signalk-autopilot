/* eslint-disable @typescript-eslint/no-explicit-any */
/*
 * Copyright 2019 Scott Bender <scott@scottbender.net>
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Autopilot } from './index'
import { toActionPromise } from './actionPromise'
import { ActionResult } from '@signalk/server-api'
import {
  PGN,
  PGN_130850_SimnetCommandApHeading,
  PGN_130850_SimnetCommandApNav,
  PGN_130850_SimnetCommandApNodrift,
  PGN_130850_SimnetCommandApStandby,
  PGN_130850_SimnetCommandApTack,
  PGN_130850_SimnetCommandApWind,
  PGN_130850_SimnetCommandApChangeCourse,
  SimnetDirection
  //PGN_130850_SimnetCommandApStandby,
  //PGN_130850_SimnetCommandApFollowUp,
} from '@canboat/ts-pgns'

const state_path = 'steering.autopilot.state.value'

const SUCCESS_RES = { state: 'COMPLETED', statusCode: 200 } as ActionResult
const FAILURE_RES = { state: 'COMPLETED', statusCode: 400 } as ActionResult
const PENDING_RES = { state: 'PENDING', statusCode: 202 } as ActionResult

/*
const state_command = '%s,3,130850,%s,255,11,41,9F,%s,FF,FF,0A,%s,00,FF,FF,FF'
const heading_command = '%s,2,130850,%s,255,12,41,9f,%s,ff,ff,0A,1A,00,%s,ff'
const tack_command = '%s,2,130850,%s,255,12,41,9f,%s,ff,ff,0A,11,00,00,ff,ff,ff'
const start_follow_up_command =
  '%s,2,130850,%s,255,12,41,9f,%s,ff,ff,02,0E,00,ff,ff,ff,ff'
*/

// The specification's autopilot states: auto holds a heading (Simnet's
// Heading mode), noDrift is Simnet's No Drift.
const states = [
  { name: 'standby', engaged: false },
  { name: 'auto', engaged: true },
  { name: 'noDrift', engaged: true },
  { name: 'wind', engaged: true },
  { name: 'route', engaged: true }
  //{ name: 'followUp', engaged: true },
  //{ name: 'nonFollowUp', engaged: true }
]

// n2k-signalk before SignalK/n2k-signalk#404 writes Simnet's Heading mode as
// heading and No Drift as auto; later versions write auto and noDrift.
const LEGACY_STATES: { [state: string]: string } = {
  auto: 'heading',
  noDrift: 'auto'
}

// heading was this provider's name for auto, before it followed the
// specification, and is what an older n2k-signalk writes for Simnet's
// Heading mode.
function normalizeState(value: string): string {
  return value === 'heading' ? 'auto' : value
}

// The states a state change is confirmed by: the state itself, or what an
// older n2k-signalk writes for it.
function reportedAs(state: string): string[] {
  const legacy = LEGACY_STATES[state]
  return legacy ? [state, legacy] : [state]
}

// The states that hold a course, as either n2k-signalk writes them: the
// heading can be adjusted and the boat tacked.
const HOLDING_STATES = ['auto', 'noDrift', 'wind', 'heading']

export default function (app: any): Autopilot {
  const defaultDeviceid: number = 3
  const timers: any[] = []
  let discovered: string | undefined
  let srcId: number = -1

  const pilot: Autopilot = {
    id: defaultDeviceid,
    start: (props) => {
      if (props.simradDeviceId !== undefined) {
        //deviceid = props.deviceid
        pilot.id = Number(props.simradDeviceId)
        app.debug('props.deviceid:', pilot.id)
      }
      srcId =
        props.simradSrcDeviceId !== undefined
          ? Number(props.simradSrcDeviceId)
          : -1
    },

    stop: () => {
      timers.forEach((timer) => {
        clearInterval(timer)
      })
    },

    states: () => {
      return states
    },

    normalizeState,

    putTargetHeadingPromise: (value: number) =>
      toActionPromise((cb) =>
        pilot.putTargetHeading(undefined, undefined, value, cb)
      ),

    putTargetHeading: (
      _context: string,
      _path: string,
      _value: any,
      _cb: any
    ) => {
      return { message: 'Unsupported', ...FAILURE_RES }
    },

    putStatePromise: (value: string) =>
      toActionPromise((cb) => pilot.putState(undefined, undefined, value, cb)),

    putState: (context: string, path: string, value: any, cb: any) => {
      value = normalizeState(value)
      if (!states.find((s) => s.name === value)) {
        return { message: `Invalid Autopilot State: ${value}`, ...FAILURE_RES }
      } else {
        /*
        if (value === 'followUp') {
          sendN2k([
            util.format(
              start_follow_up_command,
              new Date().toISOString(),
              default_src,
              padd(pilot.id.toString(16), 2)
            )
          ])
        } else if (value === 'nonFollowUp') {
          sendN2k([
            util.format(
              start_follow_up_command,
              new Date().toISOString(),
              default_src,
              padd(deviceid.toString(16), 2)
            )
          ])
        } else */ {
          // B&G and Simrad controllers (Triton2 keypad, Zeus3, BT-1) send
          // reserved5 as 0xFF and spare9 as 0x00, and a NAC-3 ignores a
          // command with 0xFF in spare9 (#91). reserved5 is left out, so it
          // is encoded as 0xFF; spare9 is set, since canboatjs before
          // 4.0.0-beta.4 encodes a missing spare as 0xFF.
          let pgn: PGN

          switch (value) {
            case 'noDrift':
              pgn = new PGN_130850_SimnetCommandApNodrift({
                address: pilot.id,
                spare9: 0
              })
              break
            case 'route':
              pgn = new PGN_130850_SimnetCommandApNav({
                address: pilot.id,
                spare9: 0
              })
              break
            case 'auto':
              pgn = new PGN_130850_SimnetCommandApHeading({
                address: pilot.id,
                spare9: 0
              })
              break
            case 'wind':
              pgn = new PGN_130850_SimnetCommandApWind({
                address: pilot.id,
                spare9: 0
              })
              break
            default:
            case 'standby':
              pgn = new PGN_130850_SimnetCommandApStandby({
                address: pilot.id,
                spare9: 0
              })
              break
          }

          sendN2k([pgn])
        }

        verifyChange(app, state_path, reportedAs(value), cb)
        return PENDING_RES
      }
    },

    putTargetWindPromise: (value: number) =>
      toActionPromise((cb) =>
        pilot.putTargetWind(undefined, undefined, value, cb)
      ),

    putTargetWind: (_context: string, _path: string, _value: any, _cb: any) => {
      return { message: 'Unsupported', ...FAILURE_RES }
    },

    putAdjustHeadingPromise: (value: number) =>
      toActionPromise((cb) =>
        pilot.putAdjustHeading(undefined, undefined, value, cb)
      ),

    putAdjustHeading: (context: string, path: string, value: any, _cb: any) => {
      const state = app.getSelfPath(state_path)

      if (!HOLDING_STATES.includes(state)) {
        return {
          message: 'Autopilot not in auto, noDrift or wind mode',
          ...FAILURE_RES
        }
      } else {
        // A positive adjustment turns the boat to starboard, as the
        // Raymarine providers' +1 key does. Simnet's direction is the sign
        // of the change to the target: a heading grows turning to
        // starboard, a signed apparent wind angle shrinks. So B&G and Simrad
        // controllers send Port for their starboard keys in wind mode, and
        // this does the same.
        const starboard = state === 'wind' ? value < 0 : value > 0
        const pgn = new PGN_130850_SimnetCommandApChangeCourse({
          address: pilot.id,
          spare9: 0,
          direction: starboard
            ? SimnetDirection.Starboard
            : SimnetDirection.Port,
          angle: degsToRad(Math.abs(value))
        })
        sendN2k([pgn])
        //verifyChange(app, target_wind_path, new_value, cb)
        return SUCCESS_RES
      }
    },

    putTackPromise: (value: string) =>
      toActionPromise((cb) => pilot.putTack(undefined, undefined, value, cb)),

    putTack: (_context: string, _path: string, _value: any, _cb: any) => {
      const state = app.getSelfPath(state_path)

      if (!HOLDING_STATES.includes(state)) {
        return {
          message: 'Autopilot not in auto, noDrift or wind mode',
          ...FAILURE_RES
        }
      } else {
        sendN2k([
          new PGN_130850_SimnetCommandApTack({
            address: pilot.id,
            unknownA: 0,
            unknownB: 0
          })
        ])
        return SUCCESS_RES
      }
    },

    putAdvanceWaypointPromise: () =>
      toActionPromise((cb) =>
        pilot.putAdvanceWaypoint(undefined, undefined, undefined, cb)
      ),

    putAdvanceWaypoint: (
      _context: string,
      _path: string,
      _value: any,
      _cb: any
    ) => {
      return { message: 'Unsupported', ...FAILURE_RES }
    },

    properties: () => {
      let defaultId: string = pilot.id.toString() ?? defaultDeviceid.toString()

      let description = 'No Simrad AP computer Found'

      if (!discovered) {
        //let full = app.deltaCache.buildFull(undefined, [ 'sources' ])
        //if ( full && full.sources ) {
        const sources: any = app.getPath('/sources')
        if (sources) {
          Object.values(sources).forEach((v: any) => {
            if (typeof v === 'object') {
              Object.keys(v).forEach((id) => {
                if (
                  v[id] &&
                  v[id].n2k &&
                  (v[id].n2k.manufacturerCode == 'Navico' ||
                    v[id].n2k.manufacturerCode == 'Simrad') &&
                  v[id].n2k.deviceFunction == 150
                ) {
                  discovered = id
                }
              })
            }
          })
        }
      }

      if (discovered) {
        defaultId = discovered
        description = `Discovered a Simrad AP computer with id ${discovered}`
        app.debug(description)
      }

      app.debug('*** post-discovery -> defaultId', defaultId)

      return {
        simradDeviceId: {
          type: 'string',
          title: 'Simrad Autopilot NMEA2000 ID',
          description,
          default: defaultId
        },
        simradSrcDeviceId: {
          type: 'number',
          title: 'Simrad Autopilot Source NMEA2000 ID',
          description:
            "NMEA2000 Source ID to use when sending commands to the autopilot, don't change unless needed (only works with socketcan devices)",
          default: -1
        }
      }
    }
  }

  function sendN2k(msgs: PGN[]) {
    if (app.debug.enabled) {
      app.debug('n2k_msg: ' + JSON.stringify(msgs))
    }
    msgs.map(function (msg) {
      if (typeof msg === 'string') {
        app.emit('nmea2000out', msg)
      } else {
        if (srcId !== -1) {
          ;(msg as any).src = srcId
          ;(msg as any).forceSrc = true
        }
        app.emit('nmea2000JsonOut', msg)
      }
    })
  }

  return pilot
}

function getPilotError(app: any) {
  let message
  const notifs: any = app.getSelfPath('notifications.autopilot')
  if (notifs) {
    Object.values(notifs).forEach((info: any) => {
      if (info.state !== 'normal') {
        message = info.message
      }
    })
  }
  return message
}

function verifyChange(
  app: any,
  path: string,
  expected: any,
  cb: (res: any) => void
) {
  // One value, or several that each confirm the change.
  const accepted = Array.isArray(expected) ? expected : [expected]
  let retryCount = 0
  const interval = setInterval(() => {
    const val = app.getSelfPath(path)
    //app.debug('checking %s %j should be %j', path, val, expected)

    if (val !== undefined && accepted.includes(val)) {
      app.debug('SUCCESS')
      cb(SUCCESS_RES)
      clearInterval(interval)
    } else {
      const message = getPilotError(app)

      if (message || retryCount++ > 5) {
        clearInterval(interval)

        const res = {
          message:
            message ||
            `Did not receive change confirmation ${val} != ${accepted.join(' or ')}`,
          ...FAILURE_RES
        }
        cb(res)
      }
    }
  }, 1000)
}

function degsToRad(degrees: number) {
  return degrees * (Math.PI / 180.0)
}
