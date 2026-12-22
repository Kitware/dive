import { isTrainingCameras, selectTrainingCameras } from './trainingCameras';

describe('selectTrainingCameras', () => {
  it('trains on every camera for "all"', () => {
    expect(selectTrainingCameras(['left', 'right'], 'all')).toEqual(['left', 'right']);
    expect(selectTrainingCameras(['eo', 'ir', 'uv'])).toEqual(['eo', 'ir', 'uv']);
  });

  it('picks the camera named left or right', () => {
    expect(selectTrainingCameras(['right', 'left'], 'left')).toEqual(['left']);
    expect(selectTrainingCameras(['Cam_Left', 'Cam_Right'], 'right')).toEqual(['Cam_Right']);
    expect(selectTrainingCameras(['a', 'cam-right', 'b'], 'right')).toEqual(['cam-right']);
  });

  it('picks among the cameras named so when several are', () => {
    const cameras = ['right_eo', 'left_eo', 'left_ir', 'right_ir', 'center'];
    expect(selectTrainingCameras(cameras, 'left')).toEqual(['left_eo']);
    expect(selectTrainingCameras(cameras, 'right')).toEqual(['right_ir']);
  });

  it('does not match left or right inside a longer word', () => {
    expect(selectTrainingCameras(['bright', 'leftover'], 'right')).toEqual(['leftover']);
    expect(selectTrainingCameras(['bright', 'leftover'], 'left')).toEqual(['bright']);
  });

  it('recognises camel case, numbered and joined camera names', () => {
    const cameras = ['center', 'leftCam', 'RightCamera'];
    expect(selectTrainingCameras(cameras, 'left')).toEqual(['leftCam']);
    expect(selectTrainingCameras([...cameras].reverse(), 'right')).toEqual(['RightCamera']);
    expect(selectTrainingCameras(['center', 'left1', 'rightcam', 'aft'], 'left')).toEqual(['left1']);
    expect(selectTrainingCameras(['center', 'left1', 'rightcam', 'aft'], 'right')).toEqual(['rightcam']);
  });

  it('never falls back to a camera named for the other side', () => {
    expect(selectTrainingCameras(['center', 'left'], 'right')).toEqual(['center']);
    expect(selectTrainingCameras(['right', 'center'], 'left')).toEqual(['center']);
    expect(selectTrainingCameras(['left'], 'right')).toEqual([]);
  });

  it('falls back to the first and last camera in display order', () => {
    expect(selectTrainingCameras(['cam1', 'cam2'], 'left')).toEqual(['cam1']);
    expect(selectTrainingCameras(['cam1', 'cam2'], 'right')).toEqual(['cam2']);
    expect(selectTrainingCameras(['eo', 'ir', 'uv'], 'right')).toEqual(['uv']);
  });

  it('handles a dataset with no cameras', () => {
    expect(selectTrainingCameras([], 'left')).toEqual([]);
  });

  it('validates selections', () => {
    expect(isTrainingCameras('left')).toBe(true);
    expect(isTrainingCameras('center')).toBe(false);
    expect(isTrainingCameras(undefined)).toBe(false);
  });
});
