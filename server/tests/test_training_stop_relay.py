from dive_tasks.run_training import TrainingStopRelay
from dive_utils import constants


class FakeClient:
    def __init__(self, stop_requested=False):
        self.stop_requested = stop_requested
        self.puts = []

    def put(self, path):
        self.puts.append(path)

    def get(self, path):
        return {'stopRequested': self.stop_requested}


class FakeManager:
    def __init__(self):
        self.lines = []

    def write(self, text, forceFlush=False):
        self.lines.append(text)


def make_relay(tmp_path, client):
    return TrainingStopRelay(client, 'job1', tmp_path, FakeManager())


def test_nothing_happens_until_the_trainer_reports_support(tmp_path):
    client = FakeClient(stop_requested=True)
    relay = make_relay(tmp_path, client)
    relay.poll()
    assert client.puts == []
    assert not (tmp_path / constants.TrainingStopFileName).exists()


def test_support_is_reported_once(tmp_path):
    (tmp_path / constants.TrainingStopSupportedFileName).touch()
    client = FakeClient()
    relay = make_relay(tmp_path, client)
    relay.poll()
    relay.poll()
    assert client.puts == ['dive_rpc/train/job1/stop_supported']
    assert not (tmp_path / constants.TrainingStopFileName).exists()


def test_stop_request_writes_the_stop_file(tmp_path):
    (tmp_path / constants.TrainingStopSupportedFileName).touch()
    client = FakeClient(stop_requested=True)
    relay = make_relay(tmp_path, client)
    relay.poll()
    assert (tmp_path / constants.TrainingStopFileName).exists()
    assert len(relay.manager.lines) == 1
    relay.poll()
    assert len(relay.manager.lines) == 1
