import sys

from girder_worker.app import app

from dive_tasks.job_environment import hide_process_from_jobs


def main():
    """
    Because app overrides the broker configuration after our plugin
    is initialized, we have to override the module entrypoint
    and force our config to run last
    """
    hide_process_from_jobs()
    app.config_from_object('dive_tasks.celeryconfig', force=True)
    app.worker_main(argv=['worker'] + sys.argv[1:] if 'worker' not in sys.argv else sys.argv)


if __name__ == '__main__':
    main()
