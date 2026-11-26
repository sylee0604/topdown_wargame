# LAST FRONTLINE (가제)

Endless War 1~4편 스타일의 탑다운 보병 전술 슈터 (Three.js + TypeScript + Vite).

## 바로 플레이
- 웹: https://sylee0604.github.io/topdown_wargame/ (main에 push하면 GitHub Actions가 자동으로 빌드·배포)
- 로컬: `LAST_FRONTLINE.html`을 더블클릭 (서버 불필요)

## 조작
| 키 | 동작 |
| --- | --- |
| WASD | 이동 |
| 마우스 / 좌클릭 | 조준 / 사격 |
| R | 재장전 |
| 1 / 2 | 주무기 / 권총 |
| 우클릭, Space | 수류탄 (커서 위치로, 최대 14m) |
| C, Ctrl | 앉기 (명중률↑, 피격 범위↓, 낮은 엄폐물 효과↑) |
| Shift | 달리기 (명중률↓) |
| G | 바닥의 무기 줍기 (현재 무기와 교체) |
| Q / F | 분대 지점 이동 / 집결 |
| Esc / M | 일시정지 / 소리 |

## 개발
```
npm install
npm run dev      # http://127.0.0.1:5188
npm run build    # dist/index.html 한 파일로 빌드
```

## 구조
- `src/game/data.ts` — 무기 수치(반동·연사·피해·탄창), 미션 정의
- `src/game/Level.ts` — 미션별 맵 생성 (울타리, 폐허, 숲, 기관총 진지, 철조망)
- `src/game/Game.ts` — 게임 루프, 사격/탄도, 엄폐 판정, 수류탄, 적·아군 AI, 상태 전환
- `src/entities/Soldier.ts` — 병사 모델/애니메이션, 무기 상태
- `src/systems/Fx.ts`, `Sfx.ts` — 이펙트, 합성 효과음
- `src/ui/Hud.ts` — HUD, 메뉴, 결과 화면
