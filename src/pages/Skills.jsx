import { useState } from 'react';
import {
    FaReact, FaHtml5, FaCss3Alt, FaJsSquare,
    FaPhp, FaSymfony, FaGitAlt, FaDatabase
} from 'react-icons/fa';
import {
    SiMysql, SiPostgresql, SiDocker, SiVercel, SiOdoo, SiSalesforce,
    SiExpress, SiLinux, SiNginx, SiGithubactions, SiCloudflare, SiZendesk, SiN8N,
    SiTypescript, SiNextdotjs, SiTailwindcss, SiPrisma, SiSqlite
} from 'react-icons/si';
import {
    BiLogoBootstrap, BiLogoJava, BiLogoNodejs,
    BiLogoPython, BiLogoSpringBoot
} from 'react-icons/bi';
import useInViewOnce from '../hooks/useInViewOnce';

const SkillIcon = ({ icon: Icon, label }) => (
    <div className="d-flex flex-column align-items-center" style={{ width: '64px', gap: '6px' }}>
        <Icon style={{ fontSize: '28px' }} aria-hidden="true" />
        <span style={{ fontSize: '11px', color: 'var(--skills-label-color)', lineHeight: 1.2, textAlign: 'center' }}>{label}</span>
    </div>
);

const categories = [
    {
        title: "Frontend",
        skills: [
            { icon: FaHtml5,         label: "HTML5" },
            { icon: FaCss3Alt,       label: "CSS3" },
            { icon: FaJsSquare,      label: "JavaScript" },
            { icon: SiTypescript,    label: "TypeScript" },
            { icon: FaReact,         label: "React" },
            { icon: SiNextdotjs,     label: "Next.js" },
            { icon: BiLogoBootstrap, label: "Bootstrap" },
            { icon: SiTailwindcss,   label: "Tailwind CSS" },
        ]
    },
    {
        title: "Backend",
        skills: [
            { icon: FaPhp,             label: "PHP" },
            { icon: FaSymfony,         label: "Symfony" },
            { icon: BiLogoJava,        label: "Java" },
            { icon: BiLogoSpringBoot,  label: "Spring Boot" },
            { icon: BiLogoPython,      label: "Python" },
            { icon: BiLogoNodejs,      label: "Node.js" },
            { icon: SiExpress,         label: "Express" },
            { icon: FaDatabase,        label: "SQL" },
            { icon: SiMysql,           label: "MySQL" },
            { icon: SiPostgresql,      label: "PostgreSQL" },
            { icon: SiSqlite,          label: "SQLite" },
            { icon: SiPrisma,          label: "Prisma" },
        ]
    },
    {
        title: "Outils & DevOps",
        skills: [
            { icon: FaGitAlt,    label: "Git" },
            { icon: SiDocker,    label: "Docker" },
            { icon: SiGithubactions, label: "GitHub Actions" },
            { icon: SiLinux,     label: "Linux" },
            { icon: SiNginx,     label: "nginx" },
            { icon: SiCloudflare, label: "Cloudflare" },
            { icon: SiVercel,    label: "Vercel" },
            { icon: SiOdoo,      label: "Odoo" },
            { icon: SiN8N,       label: "n8n" },
        ]
    },
    {
        title: "Support & CRM",
        skills: [
            { icon: SiSalesforce, label: "Salesforce" },
            { icon: SiZendesk,    label: "Zendesk" },
        ]
    },
];

const FILTERS = ["Tous", ...categories.map(c => c.title)];

const Skills = () => {
    const [ref, inView] = useInViewOnce();
    const [active, setActive] = useState("Tous");

    const visible = categories.filter(c => active === "Tous" || c.title === active);

    return (
        <section
            id="skills"
            className="py-5 text-center"
            style={{ backgroundColor: 'var(--bg)', borderTop: '1px solid var(--border)' }}
        >
            <div ref={ref} className={"container reveal" + (inView ? " is-visible" : "")}>
                <h2 className="fw-bold mb-4">Mes compétences</h2>

                <div className="d-flex justify-content-center flex-wrap gap-2 mb-5">
                    {FILTERS.map(f => (
                        <button
                            key={f}
                            type="button"
                            className="theme-pill"
                            aria-pressed={active === f}
                            onClick={() => setActive(f)}
                            style={{
                                fontSize: '13px',
                                padding: '6px 18px',
                                border: '1px solid',
                                cursor: 'pointer',
                                transition: 'all 0.2s ease',
                                borderColor: active === f ? 'var(--accent-fill)' : 'var(--border)',
                                backgroundColor: active === f ? 'var(--accent-fill)' : 'var(--tag-bg)',
                                color: active === f ? 'var(--on-accent)' : 'var(--tag-color)',
                            }}
                        >
                            {f}
                        </button>
                    ))}
                </div>

                <div key={active} className="row justify-content-center fade-swap">
                    {visible.map(cat => (
                        <div key={cat.title} className="col-md-4 mb-5">
                            <h3 className="h4 text-primary mb-4">{cat.title}</h3>
                            <div className="d-flex flex-wrap justify-content-center gap-3">
                                {cat.skills.map(s => (
                                    <SkillIcon key={s.label} icon={s.icon} label={s.label} />
                                ))}
                            </div>
                        </div>
                    ))}
                </div>

            </div>
        </section>
    );
};

export default Skills;
