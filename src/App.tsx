// The GM window's layout: the library panel, the toolbar (with what the players
// see at its right), the grid bar, the tool rail beside the map area
// with the current tool's hint, and the dialogs. What they show and do comes
// from useGmController.

import { MapLibraryPanel } from './components/MapLibraryPanel';
import { MapStage } from './components/MapStage';
import { Toolbar } from './components/Toolbar';
import { ToolRail } from './components/ToolRail';
import { PlayerStatusBar } from './components/PlayerControls';
import { ShortcutsDialog, WelcomeDialog } from './components/Dialogs';
import { SettingsDialog } from './components/SettingsDialog';
import { BackupsDialog } from './components/BackupsDialog';
import { ReportDialog } from './components/ReportDialog';
import { GridCalibrationBar } from './components/GridCalibrationBar';
import { ToolHint } from './components/ToolHint';
import { useGmController } from './hooks/useGmController';
import { NotificationHost } from './ui/notify';

export function App() {
  const gm = useGmController();
  const { playerScreen, dialogs, calibration } = gm;

  return (
    <div className="flex h-full bg-ground text-ink">
      <MapLibraryPanel
        library={gm.library}
        tokens={gm.tokens}
        playerScreen={playerScreen}
        hidden={!gm.settings.showLibrary || gm.settings.interfaceHidden}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Hidden, not removed, so the toolbar keeps its state while the map fills the window */}
        <div className={gm.settings.interfaceHidden ? 'hidden' : 'contents'}>
          <Toolbar
            tools={gm.tools}
            tokens={gm.tokens}
            settings={gm.settings}
            app={gm.app}
            playerView={gm.playerView}
            playerScreen={playerScreen}
          />
        </div>
        {/* With the interface hidden, the toolbar's player controls are hidden
          too: this line still says when players don't see the map */}
        {gm.settings.interfaceHidden && <PlayerStatusBar playerScreen={playerScreen} />}

        {calibration && (
          <GridCalibrationBar
            calibration={calibration.calibration}
            preview={calibration.preview}
            hasGrid={calibration.hasGrid}
            fits={calibration.fits}
            mapSize={calibration.mapSize}
            turned={calibration.turned}
            placedOffset={calibration.placedOffset}
            canOffset={calibration.canOffset}
            onChange={calibration.change}
            onMethod={calibration.chooseMethod}
            onStepFit={calibration.stepFit}
            onSave={calibration.save}
            onRemove={calibration.remove}
            onCancel={calibration.cancel}
          />
        )}

        <div className="flex min-h-0 flex-1">
          {!gm.settings.interfaceHidden && (
            <ToolRail
              tool={gm.tools.tool}
              setTool={gm.tools.setTool}
              hasMap={gm.tools.hasMap}
              hiddenTools={gm.settings.hiddenTools}
              showLibrary={gm.settings.showLibrary}
              toggleLibrary={gm.settings.toggleLibrary}
            />
          )}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <MapStage {...gm.stage} />
            {gm.tools.hasMap && gm.settings.showToolHints && !gm.settings.interfaceHidden && !calibration && (
              <ToolHint
                tool={gm.tools.tool}
                fogShape={gm.tools.fogShape}
                wallMode={gm.tools.wallMode}
                pingTool={gm.tools.pingTool}
                wheelZoomsView={gm.settings.wheelZoomsView}
              />
            )}
          </div>
        </div>
      </div>

      {dialogs.open === 'settings' && (
        <SettingsDialog
          settings={gm.settings}
          app={gm.app}
          viewportSize={dialogs.viewportSize}
          squareCheck={dialogs.squareCheck}
          setSquareCheck={dialogs.setSquareCheck}
          onClose={dialogs.close}
        />
      )}
      {dialogs.open === 'backups' && (
        <BackupsDialog list={dialogs.listBackups} restore={dialogs.restoreBackup} onClose={dialogs.close} />
      )}
      {dialogs.open === 'report' && (
        <ReportDialog
          make={dialogs.makeReport}
          save={dialogs.saveReport}
          openIssues={dialogs.openIssues}
          onClose={dialogs.close}
        />
      )}
      {dialogs.open === 'shortcuts' && <ShortcutsDialog onClose={dialogs.close} />}
      {dialogs.open === 'welcome' && (
        <WelcomeDialog
          showOnStartup={dialogs.showWelcome}
          onShowOnStartupChange={dialogs.setShowWelcome}
          onOpenSettings={gm.app.openSettings}
          onOpenShortcuts={gm.app.openShortcuts}
          onClose={dialogs.close}
        />
      )}
      <NotificationHost />
    </div>
  );
}

export default App;
