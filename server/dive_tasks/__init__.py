import logging

from girder_worker import GirderWorkerPluginABC

logging.basicConfig(format="%(levelname)s:%(message)s", level=logging.INFO)


class DIVEPlugin(GirderWorkerPluginABC):
    def __init__(self, app, *args, **kwargs):
        self.app = app
        from dive_tasks.manager import patch_job_manager_class
        from dive_tasks.message_format import restrict_message_formats

        restrict_message_formats()
        patch_job_manager_class()

    def task_imports(self):
        from dive_tasks.job_liveness import patch_task_class

        patch_task_class()
        # Return a list of python importable paths to the
        # plugin's path directory
        # worker_girder_events first: bind Girder handlers before any task module loads.
        return [
            'dive_tasks.worker_girder_events',
            'dive_tasks.upgrade_pipelines',
            'dive_tasks.run_pipeline',
            'dive_tasks.run_training',
            'dive_tasks.run_scoring',
            'dive_tasks.convert_video',
            'dive_tasks.convert_images',
            'dive_tasks.import_coco',
            'dive_tasks.split_stitched',
            'dive_tasks.finalize_multicam',
            'dive_tasks.annotation_stats',
            'dive_tasks.tasks',
            'dive_tasks.local_tasks',
        ]
