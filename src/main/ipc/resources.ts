// Copyright (c) 2026 Colima Desktop contributors, Michael Li, and GitHub Copilot
import { ipcMain } from 'electron';
import { ipcChannels } from '../../ipcChannels';
import { ColimaError } from '../services/colimaService';
import { ContainerStartError, validatePortBindings } from '../services/dockerService';
import { ContainerCreationError } from '../../containerCreation';
import { errorDetail } from '../../errors';
import type { DesktopSession } from '../session';
import { respond } from './result';
import { requireAppSender } from './sender';

interface ResourceIpc {
  session: DesktopSession;
  hub: {
    searchImages(query: unknown): Promise<unknown>;
    credentials(repository: unknown): import('../runtime/contracts').RegistryAuth;
    pushCredentials(): import('../runtime/contracts').RegistryAuth | null;
  };
  rendererUrl: string;
}

/**
 * Container, image, and volume IPC. Every mutating call takes the session's
 * exclusive gate. Read calls select the runtime port and translate adapter
 * failures into the localized error the page already handles.
 */
export function registerResourceIpc({ session, hub, rendererUrl }: ResourceIpc): void {
  ipcMain.handle(ipcChannels.listContainers, () => respond(async () => {
    try {
      return await session.resources().listContainers();
    } catch (error) {
      throw new ColimaError('errorDocker', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.containerMetrics, () => respond(async () => {
    try {
      return await session.resources().metrics();
    } catch (error) {
      throw new ColimaError('errorDockerMetrics', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.containerImage, (_event, id: unknown) => respond(async () => {
    try {
      return await session.resources().image(id);
    } catch (error) {
      throw new ColimaError('errorDockerImage', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.containerProperties, (_event, id: unknown) => respond(async () => {
    try {
      return await session.resources().containerProperties(id);
    } catch (error) {
      throw new ColimaError('errorContainerProperties', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.containerConfiguration, (_event, id: unknown) => respond(async () => {
    try {
      return await session.resources().containerConfiguration(id);
    } catch (error) {
      throw new ColimaError('errorContainerReconfigure', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.reconfigureContainer, (_event, id: unknown, configuration: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      await session.resources().reconfigureContainer(id, configuration);
    } catch (error) {
      throw new ColimaError('errorContainerReconfigure', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.updateContainerResources, (_event, id: unknown, expected: unknown, changes: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      return await session.resources().updateContainerResources(id, expected, changes);
    } catch (error) {
      throw new ColimaError('errorContainerResources', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.listImages, () => respond(async () => {
    try {
      return await session.resources().listImages();
    } catch (error) {
      throw new ColimaError('errorDockerImages', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.inspectImage, (_event, id: unknown) => respond(async () => {
    try {
      return await session.resources().inspectImage(id);
    } catch (error) {
      throw new ColimaError('errorDockerImage', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.imageHistory, (_event, id: unknown) => respond(async () => {
    try {
      return await session.resources().imageHistory(id);
    } catch (error) {
      throw new ColimaError('errorDockerImageHistory', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.searchHubImages, (_event, query: unknown) => respond(async () => {
    try {
      return session.runtime === 'containerd' ? await hub.searchImages(query) : await session.requireDocker().searchHub(query);
    } catch (error) {
      if (error instanceof ContainerCreationError) throw new ColimaError(error.key);
      throw new ColimaError('errorHubSearch', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.pullImage, (event, repository: unknown, tag: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      await session.resources().pullPublicHubImage(repository, tag, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send(ipcChannels.pullImageProgress, progress);
      });
    } catch (error) {
      if (error instanceof ContainerCreationError) throw new ColimaError(error.key);
      throw new ColimaError('errorHubPull', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.validateContainerPorts, (_event, ports: unknown) => respond(async () => {
    try {
      validatePortBindings(ports);
    } catch (error) {
      if (error instanceof ContainerCreationError) throw new ColimaError(error.key);
      throw error;
    }
  }));
  ipcMain.handle(ipcChannels.createContainer, (event, options: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      return await session.resources().createContainer(options, (stage, detail) => {
        if (!event.sender.isDestroyed()) event.sender.send(ipcChannels.createProgress, stage, detail);
      });
    } catch (error) {
      if (error instanceof ContainerCreationError) throw new ColimaError(error.key);
      if (error instanceof ContainerStartError) throw new ColimaError('errorContainerStart', { id: error.id, detail: error.detail });
      throw new ColimaError('errorCreateContainer', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.runImage, (_event, id: unknown, name: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      await session.resources().runImage(id, name);
    } catch (error) {
      throw new ColimaError('errorDockerImageAction', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.tagImage, (_event, id: unknown, reference: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      await session.resources().tagImage(id, reference);
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorDockerImageAction', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.pushImage, (event, target: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    const credentials = hub.pushCredentials();
    const redact = (text: string) => credentials ? text.replaceAll(credentials.password, '[redacted]') : text;
    try {
      requireAppSender(event, rendererUrl, 'Invalid Docker Hub IPC sender');
      const progress = (transfer: import('../../types').ImageTransferProgress) => {
        if (!event.sender.isDestroyed()) event.sender.send(ipcChannels.pushImageProgress, {
          ...transfer, status: redact(transfer.status), layer: transfer.layer ? redact(transfer.layer) : undefined
        });
      };
      await session.resources().pushImage(target, credentials, progress);
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorDockerImagePush', { detail: redact(errorDetail(error)) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.removeImage, (_event, target: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      await session.resources().removeImage(target);
    } catch (error) {
      throw new ColimaError('errorDockerImageAction', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.listVolumes, () => respond(async () => {
    try {
      return await session.volumeCatalog().list();
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorDockerVolumes', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.volumeSizes, () => respond(async () => {
    try {
      return await session.volumeCatalog().sizes();
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorVolumeSizes', { detail: errorDetail(error) });
    }
  }));
  ipcMain.handle(ipcChannels.createVolume, (_event, name: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      await session.volumeCatalog().create(name);
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorVolumeAction', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.cloneVolume, (_event, source: unknown, destination: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      session.requireDocker();
      await session.dockerVolumes.clone(source, destination);
    } catch (error) {
      throw new ColimaError('errorVolumeAction', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.removeVolume, (_event, name: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      await session.volumeCatalog().remove(name);
    } catch (error) {
      if (error instanceof ColimaError) throw error;
      throw new ColimaError('errorVolumeAction', { detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
  ipcMain.handle(ipcChannels.performContainer, (_event, action: unknown, id: unknown) => respond(async () => {
    if (session.actionInProgress) throw new ColimaError('errorBusy');
    session.actionInProgress = true;
    try {
      await session.resources().perform(action, id);
    } catch (error) {
      throw new ColimaError('errorDockerAction', { name: typeof id === 'string' ? id : '?', detail: errorDetail(error) });
    } finally {
      session.actionInProgress = false;
    }
  }));
}
