import contextlib
import importlib.util
import io
import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/world-refill/sensor_node.py'
spec = importlib.util.spec_from_file_location('refill_sensor_node', SCRIPT)
node = importlib.util.module_from_spec(spec)
spec.loader.exec_module(node)


class RefillNodeTest(unittest.TestCase):
    def test_contact_reads_a_stable_interval(self):
        sleep = Mock()
        value = node.stable_contact(lambda: True, sleep)
        self.assertIs(value['seated'], True)
        self.assertEqual(sleep.call_count, 4)
        self.assertFalse(node.stable_contact(lambda: False, sleep)['seated'])
        with self.assertRaisesRegex(ValueError, 'changed'):
            node.stable_contact(iter([True, True, False, True, True]).__next__, sleep)

    def test_crc_error_drops_retained_temperature(self):
        self.assertEqual(node.w1_temperature('00 00 : crc=1f YES\n00 00 t=21750\n'), 21.75)
        for value in ('00 : crc=1f NO\n00 t=21750', '00 : crc=1f YES\n00', ''):
            with self.assertRaises(ValueError):
                node.w1_temperature(value)

    def test_bus_status_and_termination(self):
        self.assertIsNone(node.ezo_reply(b'\xfe'))
        self.assertEqual(node.ezo_reply(b'\x01?O,EC\x00\x00'), '?O,EC')
        for packet in (b'', b'\xff', b'\x02\x00', b'\x01', b'\x0123', b'\x01\xff\x00'):
            with self.assertRaises(ValueError):
                node.ezo_reply(packet)

    @patch.object(node.time, 'sleep')
    def test_busy_retries_without_resending_command(self, _sleep):
        class Messages:
            @staticmethod
            def write(address, data):
                return bytes(data)

            @staticmethod
            def read(address, count):
                return bytearray(count)

        packets = iter([b'\xfe', b'\x01219.5\x00'])
        commands = []

        def transfer(msg):
            if type(msg) is bytes:
                commands.append(msg)
            else:
                data = next(packets)
                msg[:len(data)] = data

        bus = SimpleNamespace(i2c_rdwr=transfer)
        self.assertEqual(node.ezo_command(bus, Messages, 0x64, 'RT,21.750', 0.9), '219.5')
        self.assertEqual(commands, [b'RT,21.750'])

    def test_calibration_and_output_layout_are_checked_before_measuring(self):
        for output in ['?O,EC,TDS,S,SG', '?,O,EC,TDS,S,SG']:
            query = Mock(side_effect=['?i,EC,2.16', '?CAL,2', output, '320,170,0.02,1.00'])
            value, at_ms = node.fill_sample(query, lambda: 23.75, iter([100, 1090]).__next__)
            self.assertEqual(value['conductivityUsCm'], 320)
            self.assertEqual(value['calibrationPoints'], 3)
            self.assertEqual(value['tempC'], 23.75)
            self.assertEqual(value['temperatureAtMs'], 100)
            self.assertEqual(at_ms, 1090)
            self.assertEqual([c.args[0] for c in query.call_args_list], ['i', 'Cal,?', 'O,?', 'RT,23.750'])
        for replies in [
            ['?i,ORP,1.0'], ['?i,EC,2.16', '?CAL,0'],
            ['?i,EC,2.16', '?CAL,1', '?O,TDS'],
            ['?i,EC,2.16', '?CAL,1', '?O,EC,EC'],
            ['?i,EC,2.16', '?CAL,1', '?O,EC,TDS', '320'],
            ['?i,EC,2.16', '?CAL,1', '?O,EC', 'nan'],
        ]:
            with self.assertRaises(ValueError):
                node.fill_sample(Mock(side_effect=replies), lambda: 21)

    def test_sgp_uses_measured_compensation(self):
        gas = Mock()
        gas.measure_index.return_value = 130
        self.assertEqual(node.read_air(gas, SimpleNamespace(measurements=(21.1, 43.8))), (130, 21.1, 43.8))
        gas.measure_index.assert_called_once_with(temperature=21.1, relative_humidity=43.8)
        with self.assertRaises(ValueError):
            node.read_air(gas, SimpleNamespace(measurements=(21, float('nan'))))

    def test_sampling_does_not_drift_through_warmup_and_median_baseline(self):
        clock = [0.]
        starts = []
        indices = iter([0, 0, 0, 99, 101, 100, 125, 159])

        def sleep(duration):
            clock[0] += duration

        def read():
            starts.append(clock[0])
            clock[0] += 0.030
            return next(indices), 21.5, 48.5

        with contextlib.redirect_stderr(io.StringIO()):
            samples = list(node.monitor_air(read, 2, 3, 2, clock=lambda: clock[0], sleep=sleep,
                                             wall=lambda: round(1000 * clock[0])))
        self.assertEqual(starts, list(range(8)))
        self.assertEqual([item[1] for item in samples], [6030, 7030])
        self.assertEqual([item[0]['index'] for item in samples], [125, 159])
        self.assertEqual(samples[1][0]['baseline'], 100)
        self.assertEqual(samples[1][0]['baselineStartMs'], 3030)
        self.assertEqual(samples[1][0]['baselineEndMs'], 5030)

    def test_interrupted_cadence_is_not_caught_up_with_fabricated_samples(self):
        times = iter([0, 0, 2])
        with self.assertRaisesRegex(ValueError, 'cadence'):
            list(node.monitor_air(lambda: (120, 20, 40), 0, 1, 1, clock=times.__next__, sleep=lambda _: None))

    def test_event_preserves_instrument_calibration_and_acquisition_time(self):
        args = SimpleNamespace(source='dock', sense='touch', bay='Bay 2', instrument='switch-3', calibration='seat-check-1')
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            node.emit(args, {'seated': True}, 12345)
        event = json.loads(out.getvalue())
        self.assertEqual(event['atMs'], 12345)
        self.assertEqual(event['calibration'], 'seat-check-1')
        self.assertEqual(event['instrument'], 'switch-3')
        self.assertEqual(event['value'], {'seated': True})
        self.assertTrue(event['id'])


if __name__ == '__main__':
    unittest.main()
