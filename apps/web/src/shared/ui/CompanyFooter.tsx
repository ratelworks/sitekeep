/**
 * 회사 표기 푸터 — 라텔웍스 ux-guide F-09·가-8(agent 테마): 「Developed by」 + R/ITEL WORKS 메일 링크
 * (Presentation 16·900, 밑줄 없음), 본문과 24 띄우고 위에 구분선, 문서 흐름 맨 끝.
 * 「정보」는 고친 소스를 내주는 자리(AGPL §13 — 소개 화면의 소스 링크)라 함께 둔다.
 */
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";

const COMPANY_MAIL = "mailto:dev@ratelworks.co.kr";
// 회사 표기는 브랜드 표기라 번역하지 않는다(ux-guide 가-8 — 모든 언어에서 같은 글)
const DEVELOPED_BY = "Developed by";
const COMPANY = "R/ITEL WORKS";

export function CompanyFooter() {
  const { t } = useTranslation("auth");
  return (
    <footer className="agent-footer">
      <p>
        {DEVELOPED_BY} <a className="agent-footer-company" href={COMPANY_MAIL}>{COMPANY}</a>
        <span className="agent-footer-sep"> · </span>
        <Link to="/about">{t("login.actions.about")}</Link>
      </p>
    </footer>
  );
}
