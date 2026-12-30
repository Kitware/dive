from pathlib import Path

from dive_tasks.pipeline_discovery import (
    extract_pipe_metadata,
    load_static_pipelines,
    load_training_configurations,
    parse_pipe_type_and_name,
)


def test_parse_pipe_type_and_name_stereo():
    assert parse_pipe_type_and_name('stereo_detect_and_measure_gmm_motion') == (
        'stereo',
        'detect and measure gmm motion',
    )


def test_parse_pipe_type_and_name_detector():
    assert parse_pipe_type_and_name('detector_gmm_motion') == (
        'detector',
        'gmm motion',
    )


def test_parse_pipe_type_and_name_multicam_suffix_hyphen():
    assert parse_pipe_type_and_name('utility_register_frames_2-cam') == (
        '2-cam',
        'utility register frames 2-cam',
    )


def test_parse_pipe_type_and_name_multicam_suffix_underscore_cam():
    assert parse_pipe_type_and_name('detector_arctic_seal_2_cam') == (
        '2-cam',
        'detector arctic seal 2 cam',
    )


def test_parse_pipe_type_and_name_one_cam_stays_detector():
    assert parse_pipe_type_and_name('detector_foo_1_cam') == (
        'detector',
        'foo 1 cam',
    )


def test_load_static_pipelines_includes_stereo_and_multicam(tmp_path: Path):
    (tmp_path / 'stereo_detect_and_measure_gmm_motion.pipe').write_text('# Description: test\n')
    (tmp_path / 'utility_register_frames_2-cam.pipe').write_text('')
    (tmp_path / 'utility_register_frames_3-cam.pipe').write_text('')
    (tmp_path / 'detector_gmm_motion.pipe').write_text('')

    pipedict = load_static_pipelines(tmp_path)
    assert 'stereo' in pipedict
    assert pipedict['stereo']['pipes'][0]['type'] == 'stereo'
    assert '2-cam' in pipedict
    assert '3-cam' in pipedict
    assert 'detector' in pipedict


def test_load_static_pipelines_excludes_seagis(tmp_path: Path):
    (tmp_path / 'detector_seagis_motion.pipe').write_text('')
    (tmp_path / 'detector_gmm_motion.pipe').write_text('')

    pipedict = load_static_pipelines(tmp_path)
    assert 'detector' in pipedict
    assert len(pipedict['detector']['pipes']) == 1
    assert 'seagis' not in pipedict['detector']['pipes'][0]['pipe'].lower()


def test_load_static_pipelines_excludes_common_stereo(tmp_path: Path):
    (tmp_path / 'common_stereo_fish_tracker.pipe').write_text('')
    (tmp_path / 'common_stereo_input.pipe').write_text('')

    pipedict = load_static_pipelines(tmp_path)
    assert 'stereo' not in pipedict
    assert 'common' not in pipedict


def test_extract_pipe_metadata_requires_calibration(tmp_path: Path):
    pipe = tmp_path / 'stereo_foo.pipe'
    pipe.write_text(
        '\n'.join(
            [
                '# Description: stereo measurement',
                '# Requires Calibration: True',
                '# Input: TRACK',
                '# Output: TRACK',
            ]
        )
    )

    metadata = extract_pipe_metadata(pipe)

    assert metadata['requiresCalibration'] is True
    assert metadata['description'] == 'stereo measurement'
    assert metadata['inputType'] == 'TRACK'
    assert metadata['outputType'] == 'TRACK'
    assert metadata.get('calibrationKeys') is None


def test_extract_pipe_metadata_calibration_keys(tmp_path: Path):
    pipe = tmp_path / 'stereo_disparity.pipe'
    pipe.write_text(
        '\n'.join(
            [
                '# Description: rectified disparity',
                '# Requires Calibration: True',
                '# Calibration Keys: depth_map:computer:ocv_stereo_disparity:calibration_file'
                ' stereo_pairing:cameras_directory',
            ]
        )
    )

    metadata = extract_pipe_metadata(pipe)

    assert metadata['calibrationKeys'] == [
        'depth_map:computer:ocv_stereo_disparity:calibration_file',
        'stereo_pairing:cameras_directory',
    ]
    # The header must not bleed into the multi-line description.
    assert metadata['description'] == 'rectified disparity'


def test_extract_pipe_metadata_camera_order(tmp_path: Path):
    pipe = tmp_path / 'detector_seal_3-cam.pipe'
    pipe.write_text(
        '\n'.join(
            [
                '# Description: three camera detector',
                '# Camera Order: EO, UV, IR',
                '# Input: IMAGE (per camera)',
            ]
        )
    )

    metadata = extract_pipe_metadata(pipe)

    assert metadata['cameraOrder'] == ['EO', 'UV', 'IR']
    assert 'registrationWarps' not in metadata
    # The header must not bleed into the multi-line description.
    assert metadata['description'] == 'three camera detector'
    assert 'cameraOrder' not in extract_pipe_metadata(
        _write(tmp_path, 'detector_plain.pipe', ['# Description: none'])
    )


def test_extract_pipe_metadata_registration_warps(tmp_path: Path):
    pipe = _write(
        tmp_path,
        'detector_seal_3-cam.pipe',
        [
            '# Description: three camera detector',
            'process input1',
            '  :: video_input',
            'process warp3',
            '  :: warp_detections',
            '  :transformation_file  registration_camera3_to_camera1.json',
            'process warp2',
            '  :: warp_detections',
            '  :inverse true',
            'process not_a_warp',
            '  :: warp_image',
        ],
    )
    assert extract_pipe_metadata(pipe)['registrationWarps'] == [2, 3]


def _write(tmp_path: Path, name: str, lines: list) -> Path:
    pipe = tmp_path / name
    pipe.write_text('\n'.join(lines))
    return pipe


def test_extract_pipe_metadata_parses_metadata_file_key(tmp_path: Path):
    pipe = tmp_path / 'detector_stabilize.pipe'
    pipe.write_text(
        '\n'.join(
            [
                '# Description: stabilized detector',
                '# Metadata File: stabilizer:flight_log',
                '# Input: TRACK',
            ]
        )
    )

    metadata = extract_pipe_metadata(pipe)

    # The opt-in header binds the dataset's selected metadata attachment to this KWIVER key.
    assert metadata['metadataFileKey'] == 'stabilizer:flight_log'
    assert metadata['description'] == 'stabilized detector'
    assert metadata['inputType'] == 'TRACK'


def test_extract_pipe_metadata_absent_metadata_file_key(tmp_path: Path):
    pipe = tmp_path / 'detector_plain.pipe'
    pipe.write_text('# Description: plain detector\n# Input: TRACK\n')

    # A pipe that does not opt in leaves the key unset, so no file is injected.
    assert 'metadataFileKey' not in extract_pipe_metadata(pipe)


def test_extract_pipe_metadata_include_override_default(tmp_path: Path):
    """Wrapper assignment without DIVE_PARAM updates an included param default."""
    _write(
        tmp_path,
        'base.pipe',
        [
            'process foo',
            '  :: some_filter',
            '  :threshold = 0.5  # DIVE_PARAM ["Threshold", float]',
        ],
    )
    wrapper = _write(
        tmp_path,
        'wrapper.pipe',
        [
            'include base.pipe',
            'process foo',
            '  :threshold = 0.9',
        ],
    )

    params = {p['key']: p for p in extract_pipe_metadata(wrapper)['diveParams']}

    assert params['foo:threshold']['default'] == '0.9'
    assert params['foo:threshold']['label'] == 'Threshold'
    assert params['foo:threshold']['type'] == 'float'


def test_extract_pipe_metadata_bare_override_does_not_create_param(tmp_path: Path):
    """A bare assignment alone is not enough to expose a DIVE_PARAM in the UI."""
    pipe = _write(
        tmp_path,
        'detector_plain.pipe',
        [
            'process foo',
            '  :threshold = 0.9',
        ],
    )

    assert extract_pipe_metadata(pipe)['diveParams'] == []


def test_extract_pipe_metadata_same_file_override_default(tmp_path: Path):
    """Later bare assignment in the same file updates the declared default."""
    pipe = _write(
        tmp_path,
        'detector_thresh.pipe',
        [
            'process foo',
            '  :threshold = 0.5  # DIVE_PARAM ["Threshold", float]',
            '  :threshold = 0.2',
        ],
    )

    params = extract_pipe_metadata(pipe)['diveParams']
    assert len(params) == 1
    assert params[0]['default'] == '0.2'


def test_invalid_gpu_resolution_tiers(tmp_path):
    pipe = tmp_path / 'sample.pipe'
    tier = '# GPU Memory up to 1920x1080: 15.9 GB\n'
    for headers in (
        tier,
        '# GPU Memory: High\n' + tier,
        '# GPU Memory: 8 GB\n' + tier,
        '# GPU Memory: 24 GB\n' + tier + tier,
        '# GPU Memory: 24 GB\n# GPU Memory up to 4K: 8 GB\n',
    ):
        pipe.write_text(headers)
        assert extract_pipe_metadata(pipe)['gpuMemoryInvalid']


def test_gpu_resolution_tiers_are_sorted_by_area(tmp_path):
    pipe = tmp_path / 'sample.pipe'
    pipe.write_text(
        '# GPU Memory: 24 GB\n# GPU Memory up to 2560x1440: 20 GB\n'
        '# GPU Memory up to 1920x1080: 15.9 GB\n'
    )
    metadata = extract_pipe_metadata(pipe)
    assert not metadata['gpuMemoryInvalid']
    assert metadata['gpuMemoryTiers'] == [(1920 * 1080, 15.9), (2560 * 1440, 20)]


def test_conditional_gpu_memory_accepts_arbitrary_resolutions(tmp_path):
    pipe = tmp_path / 'sample.pipe'
    pipe.write_text('# GPU Memory: 22 GB if <=3017x1423, ' '9.5 GB if <=673x947, else 32 GB\n')
    metadata = extract_pipe_metadata(pipe)
    assert not metadata['gpuMemoryInvalid']
    assert metadata['gpuMemoryGB'] == 32
    assert metadata['gpuMemoryTiers'] == [(673 * 947, 9.5), (3017 * 1423, 22)]


def test_invalid_conditional_gpu_memory(tmp_path):
    pipe = tmp_path / 'sample.pipe'
    for value in (
        '15.9 GB if <=1080p else 23.9 GB',
        '15.9 GB if <=0x800 else 23.9 GB',
        '32 GB if <=1234x567 else 23.9 GB',
        '8 GB if <=1234x567, 10 GB if <=567x1234 else 23.9 GB',
        '15.9 GB if <=1234x567',
        '15.9 GB if <=1234x567, 23.9 GB',
        '15.9 GB if <=1234x567 else High',
    ):
        pipe.write_text(f'# GPU Memory: {value}\n')
        assert extract_pipe_metadata(pipe)['gpuMemoryInvalid']


def test_extract_pipe_metadata_name(tmp_path: Path):
    pipe = _write(
        tmp_path,
        'detector_fish_v2.pipe',
        ['# Description: finds fish', '# in video', '# Name: Reef Fish: v2', '# Input: IMAGE'],
    )
    metadata = extract_pipe_metadata(pipe)
    assert metadata['name'] == 'Reef Fish: v2'
    assert metadata['description'] == 'finds fish in video'

    # The filename-derived name still identifies the pipe.
    listed = load_static_pipelines(tmp_path)['detector']['pipes'][0]
    assert listed['name'] == 'fish v2'
    assert listed['metadata']['name'] == 'Reef Fish: v2'


def test_load_training_configurations_describes_configs(tmp_path: Path):
    _write(tmp_path, 'train_detector_default.conf', ['# Description: generic'])
    _write(tmp_path, 'train_yolo.conf', ['# Name: YOLO'])
    training = load_training_configurations(tmp_path)
    assert training['default'] == 'train_detector_default.conf'
    assert sorted(training['configs'], key=lambda c: c['name']) == [
        {
            'name': 'train_detector_default.conf',
            'displayName': None,
            'description': 'generic',
        },
        {'name': 'train_yolo.conf', 'displayName': 'YOLO', 'description': None},
    ]
