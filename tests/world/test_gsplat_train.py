from pathlib import Path
import struct
import pytest
from robotics.world_worker.gsplat_train import command, ply_count, REVISION

def test_training_command_bounded_and_no_viewer():
    args=command(Path('/checkout'),Path('/input'),Path('/output'),100,4)
    assert '--disable-viewer' in args and '--save-ply' in args and '--no-normalize-world-space' in args
    assert args[args.index('--max-steps')+1]=='100'
    assert len(REVISION)==40
    with pytest.raises(ValueError):command(Path('/checkout'),Path('/input'),Path('/output'),1,4)

def test_output_requires_actual_gaussian_payload(tmp_path):
    props='x y z f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3'.split()
    header='ply\nformat binary_little_endian 1.0\nelement vertex 1\n'+''.join('property float '+n+'\n' for n in props)+'end_header\n'
    file=tmp_path/'trained.ply'
    file.write_bytes(header.encode()+struct.pack('<'+'f'*len(props),*([0]*len(props))))
    assert ply_count(file)==1
    file.write_bytes(header.encode())
    with pytest.raises(ValueError):ply_count(file)
