# Bench instruments for a refill encounter

Run `sensor_node.py` on the Raspberry Pi beside the instrument. Each output line contains a measured value, acquisition time in Unix milliseconds, source role, bay, instrument ID, and calibration record ID. Use a synchronized host clock on each recorder. Select the actual bay and source during a supervised encounter. A switch or probe cannot identify which robot activated it. Combine each instrument's JSONL with the encounter's camera and acoustic observations using the [capture guide](README.md).

Use Python 3.9 or newer. Enable the Linux interfaces used by that node. Install only the dependencies for its instrument in the Pi environment (`gpiozero` for the switch, `adafruit-blinka adafruit-circuitpython-sgp40 adafruit-circuitpython-sht4x` for air, or `smbus2` for fluid). Substitute the actual labels, GPIO, and 1-Wire ROM in these examples. Use separate output files when running instruments concurrently.

## Dock contact

Use a mechanically positioned dry switch that closes to Pi ground at full seating. Configure the BCM pin as an input with its pull-up. Confirm the unseated and seated switch states against a witnessed trial and cite that record under `--calibration`. A partially seated cart should leave the switch open. Five identical samples over approximately 100 ms yield one observation. A change during that window ends the command without an observation. Collect the event immediately before the handoff decision.

```sh
python3 sensor_node.py touch --source dock --bay bay-2 --instrument dock-switch-2 \
  --calibration seat-geometry-17 --pin 17 >> contact.jsonl
```

[GPIO Zero Button wiring and BCM numbering](https://gpiozero.readthedocs.io/en/stable/api_input.html#button)

## Air at a stationary waypoint

Place the SGP40 and SHT4x together on the courier or scrubber. Hold the robot at the selected waypoint during acquisition. Start under the site's reference conditions before the activity being observed. The program samples both devices once per second, including through warmup, then takes the median of the first usable reference window. Once it prints “Site baseline acquired” to stderr, observations begin. The value contains the actual index, baseline, compensation inputs, baseline count and reference times. A relative change can justify a second visit. Identification of a particular gas requires a different measurement.

```sh
python3 sensor_node.py smell --source courier --bay bay-2 --instrument air-pair-3 \
  --calibration waypoint-air-check-5 --warmup 300 --baseline-count 60 --count 180 > air.jsonl
```

Warmup duration and reference-window length are bench settings. Characterize device run-in and baseline repeatability at the site. The code skips the algorithm's zero index while sampling continues at 1 Hz. An interrupted cadence or compensation readings outside the SGP40 operating range end this run. The site baseline is specific to the waypoint and session. The operator should collect a new baseline for a new location.

[SGP40 driver and operating range](https://docs.circuitpython.org/projects/sgp40/en/latest/api.html) · [One-hertz sampling example](https://docs.circuitpython.org/projects/sgp40/en/latest/) · [SHT4x paired measurements](https://docs.circuitpython.org/projects/sht4x/en/latest/api.html)

## Fill-line sample

Use an EZO-EC in I²C mode with a calibrated conductivity probe and a DS18B20 in the **same sample**. Record the probe, calibration standards, offline calibration procedure and source-water/product reference measurements for this outlet. Use the calibration record as the event label and enter that site's measured acceptance ranges in the encounter configuration.

```sh
python3 sensor_node.py taste --source dock --bay bay-2 --instrument fill-probe-2 \
  --calibration solution-series-12 --bus 1 --address 0x64 \
  --thermometer 28-0123456789ab >> fill.jsonl
```

The reader queries device identity, the stored two- or three-point calibration mode and active output fields. It reads the temperature through Linux `w1_slave`, checks the CRC flag, and submits the measured temperature with the EZO `RT` read command. The raw I²C response code distinguishes a completed result from a busy or failed read. Each event includes conductivity in µS/cm and the measured sample temperature. The cited site record establishes their age and applicability. These readings assess a known fill line against its reference range. Different dissolved materials can yield similar measurements.

[Atlas Scientific EZO-EC command and output reference](https://files.atlas-scientific.com/EC_EZO_Datasheet.pdf) · [Linux 1-Wire temperature and CRC format](https://docs.kernel.org/w1/slaves/w1_therm.html)

Driver parsing and timing tests run without hardware using `python3 tests/world/test_refill_node.py` from the repository root. Physical commissioning requires the three instruments, known references and independent observations of the cart.
