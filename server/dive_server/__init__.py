import logging
import os
from pathlib import Path

from girder import events, plugin
from girder.constants import AccessType
from girder.models.user import User
from girder.plugin import getPlugin
from girder.settings import SettingDefault
from girder.utility import mail_utils
from girder.utility.model_importer import ModelImporter
from girder_jobs.models.job import Job
from girder_large_image.constants import PluginSettings as LargeImageSettings

from dive_utils import constants

from .container_updates import start_updater
from .crud_annotation import GroupItem, RevisionLogItem, TrackItem
from .event import send_new_user_email
from .job_labels import add_owner_logins, label_girder_tasks
from .job_liveness import job_heartbeat, start_reaper
from .views_annotation import AnnotationResource
from .views_configuration import ConfigurationResource
from .views_dataset import DatasetResource
from .views_override import (
    countJobs,
    get_root_path_or_relative,
    list_shared_folders,
    use_private_queue,
)
from .views_rpc import RpcResource
from .views_scoring import ScoringResource

logger = logging.getLogger(__name__)


class GirderPlugin(plugin.GirderPlugin):
    def load(self, info):
        ModelImporter.registerModel('trackItem', TrackItem, plugin='dive_server')
        ModelImporter.registerModel('groupItem', GroupItem, plugin='dive_server')
        ModelImporter.registerModel('revisionLogItem', RevisionLogItem, plugin='dive_server')

        info["apiRoot"].dive_annotation = AnnotationResource("dive_annotation")
        info["apiRoot"].dive_configuration = ConfigurationResource("dive_configuration")
        info["apiRoot"].dive_dataset = DatasetResource("dive_dataset")
        info["apiRoot"].dive_rpc = RpcResource("dive_rpc")
        info["apiRoot"].dive_scoring = ScoringResource("dive_scoring")
        # required because girder doesn't load plugins in order so we need to manually load first.
        getPlugin('jobs').load(info)
        # Tile in a postprocess job, not per file on upload; an admin setting still wins.
        SettingDefault.defaults[LargeImageSettings.LARGE_IMAGE_AUTO_SET] = False
        # Setup route additions for exsting resources
        info['apiRoot'].job.route("GET", ("queued",), countJobs)
        info['apiRoot'].job.route("PUT", (":id", "dive_heartbeat"), job_heartbeat)
        start_reaper()
        start_updater()
        info["apiRoot"].user.route("PUT", (":id", "use_private_queue"), use_private_queue)
        info["apiRoot"].folder.route("GET", ("shared-folders",), list_shared_folders)
        info["apiRoot"].folder.route(
            "GET", (":id", "rootpath_or_relative"), get_root_path_or_relative
        )
        User().exposeFields(AccessType.READ, constants.UserPrivateQueueEnabledMarker)

        # Expose Job dataset association and params (login, input_folder, etc.)
        Job().exposeFields(AccessType.READ, constants.JOBCONST_DATASET_ID)
        Job().exposeFields(AccessType.READ, constants.JOBCONST_PARAMS)
        # The job lists show the stop-and-keep-model button from these
        Job().exposeFields(AccessType.READ, constants.JOBCONST_STOP_SUPPORTED)
        Job().exposeFields(AccessType.READ, constants.JOBCONST_STOP_TRAINING)
        # The admin job list shows who started each job
        Job().exposeFields(AccessType.SITE_ADMIN, 'userId')
        events.bind('rest.get.job/all.after', 'dive_job_owner_logins', add_owner_logins)
        label_girder_tasks()

        DIVE_MAIL_TEMPLATES = Path(os.path.realpath(__file__)).parent / 'mail_templates'
        mail_utils.addTemplateDirectory(str(DIVE_MAIL_TEMPLATES))

        core_girder = info['serverRoot'].apps['']
        core_girder.script_name = '/girder'
        info['serverRoot'].mount(core_girder, '/girder', core_girder.config)
        del info['serverRoot'].apps['']

        conf = {
            '/': {
                'tools.staticdir.on': True,
                'tools.staticdir.dir': '/opt/dive/clients/dive',
                'tools.staticdir.index': 'index.html',
            },
        }
        info['serverRoot'].mount(None, '', conf)
        events.bind(
            'model.user.save.created',
            'send_new_user_email',
            send_new_user_email,
        )
