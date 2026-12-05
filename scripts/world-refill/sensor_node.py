#!/usr/bin/env python3
"""Emit measured observations from one supervised refill-bay instrument to stdout."""
import argparse
import json
import math
import re
import statistics
import sys
import time
import uuid
from pathlib import Path


def acquisition_ms():
    return time.time_ns() // 1_000_000


def emit(args, value, at_ms):
    event = dict(id=str(uuid.uuid4()), source=args.source, sense=args.sense, bay=args.bay, atMs=at_ms,
                 value=value, instrument=args.instrument, calibration=args.calibration)
    print(json.dumps(event, allow_nan=False), flush=True)


def stable_contact(read, sleep=time.sleep):
    states = [read()]
    for _ in range(4):
        sleep(0.025)
        states.append(read())
    if any(type(state) is not bool or state != states[0] for state in states):
        raise ValueError('Seat contact changed during the sample. Repeat the observation.')
    return {'seated': states[0], 'samples': len(states), 'intervalMs': 25}


def w1_temperature(text):
    lines = text.splitlines()
    if len(lines) != 2 or not lines[0].endswith(' YES'):
        raise ValueError('DS18B20 returned no valid CRC.')
    match = re.search(r'\bt=(-?\d+)$', lines[1])
    if not match:
        raise ValueError('DS18B20 temperature missing.')
    temp_c = int(match[1]) / 1000
    if not -55 <= temp_c <= 125:
        raise ValueError('DS18B20 reading is outside its measurement range.')
    return temp_c


def ezo_reply(packet):
    if not packet or packet[0] not in (1, 254):
        raise ValueError('EZO-EC returned an error or no data.')
    if packet[0] == 254:
        return None
    payload, terminator, _ = packet[1:].partition(b'\0')
    if not terminator or not payload:
        raise ValueError('Incomplete EZO-EC response.')
    return payload.decode('ascii').strip()


def ezo_command(bus, message, address, command, delay):
    bus.i2c_rdwr(message.write(address, command.encode('ascii')))
    time.sleep(delay)
    for attempt in range(5):
        response = message.read(address, 32)
        bus.i2c_rdwr(response)
        result = ezo_reply(bytes(response))
        if result is not None:
            return result
        if attempt < 4:
            time.sleep(0.1)
    raise ValueError('EZO-EC remained busy.')


def fill_sample(query, temperature, wall=acquisition_ms):
    ident = query('i', 0.3).upper().split(',')
    if len(ident) != 3 or ident[:2] != ['?I', 'EC']:
        raise ValueError('I2C address did not report an EZO-EC device.')
    calibration = query('Cal,?', 0.3).upper()
    points = {'?CAL,1': 2, '?CAL,2': 3}.get(calibration)
    if points is None:
        raise ValueError('EZO-EC has no confirmed conductivity calibration.')
    # Firmware documentation shows both ?,O and ?O query prefixes.
    outputs = query('O,?', 0.3).upper().removeprefix('?,')
    fields = outputs.split(',')
    if fields[0] not in ('O', '?O') or 'EC' not in fields[1:] or len(fields[1:]) != len(set(fields[1:])):
        raise ValueError('EZO-EC output list lacks an unambiguous EC field.')
    channels = fields[1:]
    expected_order = [k for k in ('EC', 'TDS', 'S', 'SG') if k in channels]
    if channels != expected_order:
        raise ValueError('Unrecognized EZO-EC output layout.')
    temp_c = temperature()
    temp_ms = wall()
    values = query(f'RT,{temp_c:.3f}', 0.9).split(',')
    read_ms = wall()
    if len(values) != len(channels):
        raise ValueError('EZO-EC reply does not match its configured output layout.')
    conductivity = float(values[channels.index('EC')])
    if not math.isfinite(conductivity) or conductivity < 0:
        raise ValueError('Invalid measured conductivity.')
    return {'conductivityUsCm': conductivity, 'tempC': temp_c, 'temperatureAtMs': temp_ms,
            'calibrationPoints': points, 'outputs': channels}, read_ms


def monitor_air(read, warmup, baseline_count, count, *, clock=time.monotonic, sleep=time.sleep, wall=acquisition_ms):
    """Maintain the SGP40 driver's 1 Hz cadence through warmup and baseline collection."""
    deadline = clock()
    baseline = []
    first_ms = None
    remaining = count
    blackout = 0
    while remaining:
        sleep(max(0, deadline - clock()))
        if abs(clock() - deadline) > 0.25:
            raise ValueError('VOC sampling cadence was interrupted. Restart baseline collection.')
        index, temp_c, humidity = read()
        measured_ms = wall()
        deadline += 1.0
        if not math.isfinite(index) or not 0 <= index <= 500:
            raise ValueError('SGP40 returned an invalid VOC index.')
        if warmup:
            warmup -= 1
            continue
        if index == 0:
            blackout += 1
            if blackout > 60:
                raise ValueError('No usable VOC index after warmup.')
            continue
        blackout = 0
        if len(baseline) < baseline_count:
            if first_ms is None:
                first_ms = measured_ms
            baseline.append(index)
            last_ms = measured_ms
            if len(baseline) == baseline_count:
                reference = statistics.median(baseline)
                print('Site baseline acquired; monitoring this waypoint.', file=sys.stderr)
            continue
        value = {'index': index, 'baseline': reference, 'temperatureC': temp_c, 'relativeHumidityPct': humidity,
                 'baselineCount': baseline_count, 'baselineStartMs': first_ms, 'baselineEndMs': last_ms}
        yield value, measured_ms
        remaining -= 1


def read_air(sgp, sht):
    temp_c, rh = sht.measurements
    if not -10 <= temp_c <= 50 or not 0 <= rh <= 90:
        raise ValueError('Temperature or humidity falls outside the SGP40 operating range.')
    index = sgp.measure_index(temperature=temp_c, relative_humidity=rh)
    return index, temp_c, rh


def capture(args):
    if args.sense == 'touch':
        from gpiozero import Button
        with Button(args.pin, pull_up=True) as switch:
            value = stable_contact(lambda: switch.is_pressed)
            emit(args, value, acquisition_ms())
    elif args.sense == 'taste':
        from smbus2 import SMBus, i2c_msg
        if not re.fullmatch(r'28-[0-9a-fA-F]{12}', args.thermometer):
            raise ValueError('Supply the DS18B20 28-family ROM from /sys/bus/w1/devices/.')
        thermometer = Path('/sys/bus/w1/devices') / args.thermometer / 'w1_slave'
        with SMBus(args.bus) as bus:
            def query(command, delay):
                return ezo_command(bus, i2c_msg, args.address, command, delay)
            value, measured_ms = fill_sample(query, lambda: w1_temperature(thermometer.read_text()))
        emit(args, value, measured_ms)
    else:
        import board
        import adafruit_sgp40
        import adafruit_sht4x
        i2c = board.I2C()
        try:
            sgp = adafruit_sgp40.SGP40(i2c)
            sht = adafruit_sht4x.SHT4x(i2c)
            sht.mode = adafruit_sht4x.Mode.NOHEAT_HIGHPRECISION
            for value, measured_ms in monitor_air(lambda: read_air(sgp, sht), args.warmup,
                                                  args.baseline_count, args.count):
                emit(args, value, measured_ms)
        finally:
            i2c.deinit()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest='sense', required=True)
    for sense, roles in [('touch', ['dock', 'scrubber']), ('taste', ['dock']), ('smell', ['courier', 'scrubber'])]:
        mode = modes.add_parser(sense)
        mode.add_argument('--source', choices=roles, required=True)
        for key in ('bay', 'instrument', 'calibration'):
            mode.add_argument('--' + key, required=True)
        if sense == 'touch':
            mode.add_argument('--pin', type=int, required=True, help='BCM GPIO number for a dry contact to ground')
        elif sense == 'taste':
            mode.add_argument('--bus', type=int, default=1)
            mode.add_argument('--address', type=lambda s: int(s, 0), default=0x64)
            mode.add_argument('--thermometer', required=True, help='1-Wire ROM, for example 28-0123456789ab')
        else:
            mode.add_argument('--warmup', type=int, default=300, help='1 Hz warmup measurements, minimum 60')
            mode.add_argument('--baseline-count', type=int, default=60, help='site reference readings before monitoring')
            mode.add_argument('--count', type=int, default=60, help='number of 1 Hz observations to emit')
    args = parser.parse_args()
    if any(not label or label.strip() != label or len(label) > 128 or not label.isprintable()
           for label in (args.bay, args.instrument, args.calibration)):
        parser.error('Bay, instrument and calibration must be printable identifiers of 1-128 characters.')
    if args.sense == 'smell' and (args.warmup < 60 or not 1 <= args.baseline_count <= 3600 or not 1 <= args.count <= 4096):
        parser.error('Use at least 60 warmup readings, 1-3600 baseline readings, and 1-4096 observations.')
    try:
        capture(args)
    except (ImportError, OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f'Sensor capture stopped: {exc}\n')


if __name__ == '__main__':
    main()
